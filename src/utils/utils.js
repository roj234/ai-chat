import {prettyError} from "./pretty-error.ts";
import {$cleanup, $watch, debugSymbol, unconscious} from "unconscious";
import {highlightJsonLike} from "../markdown/highlight.js";
import {webviewDownloadFile} from "/vendor/jsBridge.js";
import {auxKeyboardOnly, lastScrollDirectionIsUp} from "../states.js";
import {openModal, showToast} from "../components/Layer.js";
import {base64Encode} from "@roj234/shared/base64";
import {DI_messageContainer} from "../hooks.js";
import {jsonFetch} from "/common/fetch-utils.js";
import {randomUUID, throwDOMException} from "/common/pure-utils.js";
import {SHA256} from "unconscious/common/SHA256.js";
import {AS_IS} from "@roj234/shared";
import {callPreviewImage} from "./preview-bridge.js";
import {formatSize, prettyTime} from "unconscious/common/Utils.js";

export {prettyError};

export const getRandomString = (length) => {
	const view = new Uint8Array(length);
	crypto.getRandomValues(view);
	return base64Encode(view, true, length * 4 / 3);
}

export const loadingBlock = (message) => <div className={"my-box loading"}>
	<div className="spinner"></div>
	<span>{message}</span>
</div>;

export const errorBlock = (error, title) => {
	let safeHtml;
	if (typeof error !== "string") {
		if (error instanceof Error) {
			error = prettyError(error);
		} else {
			error = highlightJsonLike(error);
			safeHtml = true;
		}
	} else {
		safeHtml = /[\[{"]/.test(error[0]);
		if (safeHtml) error = highlightJsonLike(error);
	}

	const pre = <pre className="error-text" />;
	pre[safeHtml?"innerHTML":"textContent"] = error;
	return <div className="error-block">
		<div className="-head">
			<i className="ri-error-warning-line" aria-hidden />
			{title && <b className="-title">{title}</b>}
		</div>
		{pre}
	</div>;
};

/**
 *
 * @param {File} blob
 * @param {string} className
 * @param {(File) => void} [changer]
 * @param {string} [kind]
 * @return {JSX.Element}
 */
export const createBlobDisplay = (blob, className, changer, kind) => {
	const deleted = blob.size <= 0;
	return <div className={"text-attachment"+(deleted ? " deleted" : "")}>
		<div className="attach-header">
			<i className={className}></i>
			<span className="ellipsis">{() => blob.name || "文件"}</span>
			{!deleted && <span className="attach-meta ellipsis">{() => formatSize(blob.size)}, {() => prettyTime(blob.lastModified)}上传</span>}
		</div>
		{changer
			? <label className="btn" onClick={e => e.stopPropagation()}><i className="ri-edit-2-line"></i> 替换 <input type="file" hidden={true} accept={kind} onChange={e => {
				changer(e.target.files[0]);
			}}/></label>
			: <button className="btn" disabled={deleted} onClick={() => downloadFile(blob)}>
				<i className="ri-download-line"></i> 下载
			</button>
		}
	</div>
};

export const onReuse_Callback = debugSymbol("onReuse");
export const ReuseDelegator = (node, item) => node[onReuse_Callback]?.(node, item);

const BLOB_URL = debugSymbol("ObjectUrl");
const BLOB_URL_REFCNT = debugSymbol("ObjectUrlRefCnt");
const BLOB_DATAURL = debugSymbol("DataUrl");

Blob.prototype.toUrl = function() {
	const blob = this;
	blob[BLOB_URL_REFCNT] = (blob[BLOB_URL_REFCNT] ?? 0) + 1;
	return blob[BLOB_URL] ??= URL.createObjectURL(this);
}
Blob.prototype.revokeUrl = function() {
	const blob = this;
	const url = blob[BLOB_URL];
	if (url && ! --blob[BLOB_URL_REFCNT]) {
		URL.revokeObjectURL(url);
		delete blob[BLOB_URL];
	}
}
Blob.prototype.toDataURL = function() {
	const self = this;
	return self[BLOB_DATAURL] ??= new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(reader.result);
		reader.onerror = reject;
		reader.readAsDataURL(self);
	});
}

const TIMER = /* #__PURE__ */ Symbol();
const ANIMATION_TIME = 200;

/**
 *
 * @param {HTMLElement} element
 */
export const jsHide = element => {
	clearTimeout(element[TIMER]);

	if (!element.style.display) {
		element.style.left = "-"+element.offsetWidth+"px";
		element[TIMER] = setTimeout(() => {
			element.style.display = "none";
		}, ANIMATION_TIME);
	} else {
		element.style.display = "";
		element[TIMER] = setTimeout(() => {
			element.style.left = "";
		});
	}
};

export const copyWithAnimation = (data, btn) => {
	const successCallback = btn ? () => {
		btn.className = "ri-checkbox-line ghost";
		setTimeout(() => btn.className = "ri-file-copy-line ghost", 1000);
	} : AS_IS;

	if (navigator.clipboard) {
		navigator.clipboard[typeof data === "string" ? 'writeText' : 'write'](data)
			.then(successCallback)
			.catch(() => showToast('复制失败'));
	} else {
		const input = <input value={data} />
		document.body.append(input);
		input.select();
		document.execCommand('copy');
		input.remove();
		successCallback();
	}
};

/**
 *
 * @param {string | File} src
 * @return {JSX.Element}
 * @constructor
 */
export const BlobImage = ({src}) => {
	const isBlob = typeof src !== 'string';
	const dom = <img src={isBlob ? src.toUrl() : src} alt={src.name} loading="lazy" onClick={() => callPreviewImage(src)} />;
	if (isBlob) $cleanup(dom, () => src.revokeUrl());
	return dom;
}

/**
 *
 * @param {string} message
 * @param {Function} confirm
 * @param {Function} cancel
 * @param {boolean} [isKeyboard]
 */
export const deleteWithDrawback = (message, confirm, cancel, isKeyboard) => {
	if (isKeyboard || auxKeyboardOnly) {
		openModal({
			message: '确认删除"'+message+'？',
			accent: 'danger',
			confirmMessage: '删除',
			onConfirm: confirm,
			onCancel: cancel
		});
		return;
	}

	const closeToast = showToast(<>
		<span className="dct-label">即将删除</span>
		<span className="dct-title" title={message}>{message}</span>
	</>, '', 5000, {

		onClose(byTimer) {
			if (byTimer == null) confirm();
			else cancel();
		},
		closeBtn: <button className="dct-undo" onClick={() => closeToast(1)}>撤销</button>
	});
}

/**
 *
 * @param {AiChat.Message} m
 * @return {string}
 */
export const getTextContent = m => {
	const content = unconscious(m.content);
	return Array.isArray(content) ? content.filter(e => e.type === "text" || (e.type === 'md' && e.show)).map(e => e.text).join("\n\n") :  typeof content === "string" ? content : null;
};

/**
 *
 * @param {HTMLElement} element
 */
export const indexInParent = element => Array.prototype.indexOf.call(element.parentElement.children, element);

/**
 * 通过"行为"实现的简单表单-值的响应式绑定
 * @param {HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement} formElement
 * @param {import('unconscious').Reactive<string>} variable
 */
export const bind = (formElement, variable) => {
	formElement.addEventListener("input", e => {
		variable.value = formElement.value;
	});
	// 因为queueMicrotask在空闲时统一处理事件监听器，所以这不会和上面的input发生递归
	// 除此以外，开发环境本身也有递归检查
	$watch(variable, () => {
		formElement.value = variable.value;
	});

	return formElement;
};

/**
 * @param {string|Blob|File} blob
 * @param {string} [ext]
 */
export const downloadFile = (blob, ext) => {
	const filename = blob.name || `${APP_NAME}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${ext}`;

	if (IS_ANDROID_BUILD) {
		webviewDownloadFile(blob, filename)?.catch(e => {
			showToast('下载失败：' + prettyError(e), 'error');
		});
	} else {
		const url = typeof blob === 'string' ? blob : blob.toUrl();
		const a = document.createElement('a');
		a.href = url;
		a.download = filename;
		a.click();
		queueMicrotask(() => blob.revokeUrl());
	}
};

/**
 *
 * @param {HTMLElement} element
 * @param {Function} callback
 */
export const updateOnIntersected = (element, callback) => {
	const man = new IntersectionObserver((entries) => {
		if (!entries.at(-1).isIntersecting) return;
		callback();
	});
	man.observe(element);
}

/**
 * 只克隆指定名称
 * @param obj
 * @param {Set<string>|string[]} names
 * @return {{}}
 */
export const cloneNamed = (obj, names) => {
	const result = Object.create(null);
	obj = unconscious(obj);
	for (const name of names) {
		if (name in obj) result[name] = obj[name];
	}
	return result;
};

export const requestIdleCallback = window.requestIdleCallback || window.setTimeout;

export const scrollMessagesToBottom = (force) => {
	requestAnimationFrame(() => {
		if (!unconscious(lastScrollDirectionIsUp) || force)
			DI_messageContainer.vl.scrollTo(Number.MAX_SAFE_INTEGER);
	});
};

/**
 *
 * @param {string[]} urlList
 * @param {string} pat
 * @param {string} [requiredCapability]
 * @return {Promise<[string, string[]]>}
 */
export const connectBestServer = async (urlList, pat, requiredCapability) => {
	const nonce = randomUUID();
	const exceptResult = new SHA256().update(nonce+"AiChat").toString();

	const timeout = new AbortController();
	const timer = setTimeout(() => timeout.abort(new DOMException("连接超时", "TimeoutError")), 10000);

	const testServer = async url => {
		const  { pong, cap } = await jsonFetch(url+'ping', {
			signal: timeout.signal,
			key: pat,
			body: JSON.stringify({nonce}),
		})
		if (pong === exceptResult) {
			if (requiredCapability && !cap.includes(requiredCapability))
				throwDOMException(`服务器 ${url} 不具备能力 ${requiredCapability}`);
			return cap;
		}
		throwDOMException('响应非法');
	};

	let count = urlList.length;

	return new Promise((res, rej) => {
		urlList.forEach((server) => {
			if (!server.endsWith('/')) server += '/';

			testServer(server).then((cap) => {
				timeout.abort();
				clearTimeout(timer);
				res([server, cap]);
				count--;
			}, (e) => {
				if (!--count) rej(e);
			});
		})
	});
}

export const smartButtonKeyHandler = (el) => {
	const buttons = [...el.querySelectorAll('button')];
	//buttons.forEach((btn, i) => (btn.tabIndex = i === 0 ? 0 : -1));

	const fn = (e) => {
		const idx = buttons.indexOf(document.activeElement);
		if (idx === -1) return;

		let next;
		switch (e.key) {
			case 'ArrowRight':
			case 'ArrowDown': next = (idx + 1) % buttons.length; break;
			case 'ArrowLeft':
			case 'ArrowUp':   next = (idx - 1 + buttons.length) % buttons.length; break;
			case 'Home':      next = 0; break;
			case 'End':       next = buttons.length - 1; break;
			default: return;
		}

		e.preventDefault();
		//buttons[idx].tabIndex = -1;
		//buttons[next].tabIndex = 0;
		buttons[next].focus();
	};
	el.addEventListener('keydown', fn);
	//$cleanup(toolbar, () => toolbar.removeEventListener('keydown', fn));

	return el;
};

export const dontInline = () => window._ = 0;