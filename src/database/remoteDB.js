import {config, EVENT_BUS} from "../states.js";
import {decodeObjects, serializeJSON, serializeMsgpack} from "../utils/serialization.js";
import {initSync} from "./syncClient.js";
import {decodeMsg} from "@roj234/msgpack";
import {msgpack_schema, msgpack_schema_version} from "/common/wire-compression-schema.js";
import {SHA256} from "unconscious/common/SHA256.js";
import {base64Encode} from "@roj234/shared/base64";
import {connectBestServer, prettyError} from "../utils/utils.js";
import {$state, AS_IS, debugSymbol, unconscious} from "unconscious";
import {openModal, showToast} from "../components/Layer.js";
import {delta, patch, rep} from "@roj234/shared/objects";
import {PROTOCOL_VERSION} from "/backend/sync.js";
import {
	DIFF_SNAPSHOT,
	getImmediateMessages,
	IdempotencyKeyForReplay,
	remoteDBUrl,
	resolveDBRelativeURL,
	serialLock,
	setRemoteDBUrl
} from "../database.js";
import {LRUCache} from "@roj234/lru-cache";
import {sleep, throwDOMException} from "/common/pure-utils.js";
import {isLanAddress} from "/common/isLanAddress.js";
import {IndexedDBAccess} from "../utils/dbAccess.js";

let clientId;

const [retryQueueDB] = IndexedDBAccess(APP_NAME+':retry', 1, (event) => {
	const db = event.target.result;
	db.createObjectStore('queue');
});
const retryQueue = $state();
const saveRetryQueue =  () => retryQueueDB((tx) => tx.objectStore('queue').put(unconscious(retryQueue), 0), true, "queue");

/** @type {boolean} */
export let serverAcceptMsgpack;

export const requestBackend = async (path, {body, method, signal} = {}) => {
	const headers = {
		'Accept': 'application/vnd.msgpack,application/json',
		'Content-Type': serverAcceptMsgpack ? 'application/vnd.msgpack' : 'application/json',
		'x-pv': PROTOCOL_VERSION,
		'x-sv': msgpack_schema_version,
	};
	if (clientId) headers["x-ci"] = clientId;

	const pat = config.db_pat;
	if (pat) headers["Authorization"] = 'Bearer '+pat;

	const init = {
		headers,
		method,
		signal,
		body: body && await (serverAcceptMsgpack ? serializeMsgpack(body) : serializeJSON(body)),
		referrerPolicy: "no-referrer"
	};
	let res;
	try {
		res = await fetch(remoteDBUrl+path, init);
	} catch (e) {
		if (e.message === 'Failed to fetch')
			throwDOMException("网络故障", "network_error");
		throw e;
	}

	const decode = () => {
		const contentType = res.headers.get('Content-Type');
		if (contentType === 'application/json') return res.json();
		if (contentType === 'application/vnd.msgpack') {
			serverAcceptMsgpack = true;
			return res.arrayBuffer().then(ab => {
				return decodeMsg(new DataView(ab), {
					bigint: true,
					schema: msgpack_schema
				});
			});
		}
		return res.text();
	};

	if (!res.ok) {
		let text = await decode();
		if (typeof text !== "string") {
			text.status = res.status;
			throw text;
		}

		throw {
			name: "network_error",
			status: res.status,
			message: text
		};
	}
	return decode();
};

/**
 * @type {Array}
 */
let batchQueue;

let prevError;

const runBatch = async () => {
	if (!remoteDBUrl) await initialize(true);

	const queue = batchQueue;
	batchQueue = null;

	const mq = unconscious(retryQueue) ?? (retryQueue.value = await retryQueueDB((tx) => tx.objectStore("queue").get(0), false, 'queue') ?? []);
	let mqLength = retryQueue.length;
	if (mqLength) {
		// 如果切换了数据库服务器
		if (!config._new) {
			const keys = new Set();
			queue.forEach((item) => keys.add(item[0][1]?.[IdempotencyKeyForReplay]));

			const tmp = [];
			mq.forEach(item => {
				// 这个东西不需要活过页面重载
				const key = item[1][IdempotencyKeyForReplay];
				if (key === undefined || !keys.has(key)) tmp.push([item, AS_IS, AS_IS]);
			});

			queue.unshift(...tmp);
		}
		mq.length = 0;
	}

	return requestBackend('batch', {
		method: "POST",
		body: queue.map(q => q[0])
	}).then(items => {
		for (let i = 0; i < queue.length; i++) {
			const item = items[i];
			const q = queue[i];
			const error = item?.error;
			error ? q[2](error) : q[1](item);
		}

		if (mqLength) {
			saveRetryQueue();
			prevError?.();
		}

		return true;
	}, async err => {
		// all request failed
		for (let q of queue) {
			q[2](err);

			if (/\/(set|upsert|delete)/.test(q[0][0])) {
				retryQueue.push(q[0]);
			}
		}

		if (retryQueue.length) {
			if (err.status === 413 && retryQueue.length > 1) {
				for (const one of retryQueue) {
					batchQueue ??= [];
					retryQueue.value = [one];
					runBatch();
				}
				return;
			}

			saveRetryQueue();
			prevError?.();
			prevError = showToast(<span className="row">
				<span>
					远程数据库错误:<br/>
					{prettyError(err)}<br/>
					{() => retryQueue.length} 条写入未确认<br/>
					刷新将自动重试<br/>
				</span>
				<button className="btn primary" onClick={() => {
					batchQueue ??= [];
					runBatch().then((ok) => ok && location.reload());
				}}>重试</button>
				<button className="btn danger" onClick={() => {
					retryQueue.value = [];
					saveRetryQueue();
					prevError();
				}}>丢弃</button>
			</span>, '', 0);
		}
	});
};

/**
 * @param {string} key
 * @param {boolean=false} unmarshal
 * @return {(function(*): Promise<any>)}
 */
const batched = (key, unmarshal) => value => {
	const promise = new Promise((resolve, reject) => {
		const data = [ [key, value], resolve, reject ];
		if (!batchQueue) {
			batchQueue = [data];
			setTimeout(runBatch);
		} else {
			batchQueue.push(data);
		}
	});
	return unmarshal ? promise.then(decodeObjects) : promise;
};

export const upsertConversation = batched("conversation/upsert");
export const deleteConversation = batched("conversation/delete");

const u_getConversation = batched("conversation", true);
const u_messages = batched("messages", true);

export const getConversation = conv => u_getConversation([conv.id]);

export const _copyConversationData = (conversation, src) => {
	const readyState = conversation.ready;
	for (const key in conversation) delete conversation[key];
	Object.assign(conversation, src);
	if (readyState != null) conversation.ready = readyState;
};

export const getMessages = async conversation => {
	const id = conversation.id;
	const cached = getImmediateMessages(conversation, true);
	const metadata = u_getConversation([id, cached && conversation.time]);
	const messages = u_messages(id);

	return metadata.then(json => {
		_copyConversationData(conversation, json);
		conversation.id = id;
		EVENT_BUS.post(['convSync'], conversation);
		return messages.catch(err => {
			if (err.status !== 304) throw err;
			return cached;
		});
	});
};

const u_upsertMessage = batched("message/upsert");
export const upsertMessage = async message => message.id = await u_upsertMessage(message);
export const deleteMessage = batched("message/delete");

const showIncompatibleDialog = backendVersion => {
	openModal({
		title: "通信协议不兼容",
		message:
			"检测到前后端通信协议版本不一致，可能导致功能异常或数据错误。\n\n" +
			`前端版本：${PROTOCOL_VERSION}\n` +
			`后端版本：${backendVersion}\n\n` +
			`建议：请更新${PROTOCOL_VERSION > backendVersion ? "后端" : "前端"}至匹配版本后再继续。\n` +
			"警告：数据无价，请勿在更新前执行写入操作。",
		confirmMessage: "了解风险，继续",
		accent: "danger",
		onCancel: null,
		onConfirm() {}
	});
};

export const initialize = async (urlOnly) => {
	if (urlOnly || !remoteDBUrl) {
		const servers = config.db_servers;
		let dbUrl;
		if (servers.length > 1) {
			dbUrl = (await connectBestServer(servers, config.db_pat, 'db'))[0];
		} else {
			dbUrl = servers[0];
		}
		if (!dbUrl.endsWith('/')) dbUrl += '/';

		setRemoteDBUrl(dbUrl);
		if (isLanAddress(dbUrl)) EVENT_BUS.post(['lea']);
		if (urlOnly === true) return;
	}

	EVENT_BUS.on(['kvs'], invalidateKvsCache);

	batched("version")().catch(err => {
		if (err.startsWith?.("unknown")) return ['Legacy'];
		throw err;
	}).then(([protocolVersion, maxUploadSize]) => {
		if (protocolVersion !== PROTOCOL_VERSION) {
			showIncompatibleDialog(protocolVersion);
		}
		maxBlobSize = maxUploadSize;
	});
	return batched("sync")().then(async syncServer => {
		if (syncServer) {
			clientId = await initSync(resolveDBRelativeURL(syncServer).replace(/^http/, "ws"));
		}
	});
};

export const listConversations = batched("conversations");

export const searchMessages = keyword => requestBackend(`search?keyword=${encodeURIComponent(keyword)}`);

export const getKV = batched("kv", true);
const u_setKV = batched("kv/set");
const u_deleteKV = batched("kv/delete");

export const setKV = (key, value) => value === undefined ? u_deleteKV(key) : u_setKV([key, value]);

// values这个接口主要是给备份(导出)用的
export const kvListGetValues = batched("kvs/values", true);

export const kvListGetKeys = batched("kvs", true);

const u_getKVList = batched("kvs/value", true);
const u_upsertKVList = batched("kvs/upsert");
const u_deleteKVList = batched("kvs/delete");

/** @type {Map<string, AiChat.IDBKVList & Object>} */
const kvsCache = new LRUCache(100);
export const clearKvsCache = () => kvsCache.clear();
const invalidateKvsCache = (name, path) => {
	kvsCache.delete(path[1]+':'+name);
};

/**
 * @param {string} type
 * @param {string} name
 * @return {Promise<Object>}
 */
export const kvListGet = async (type, name) => {
	if (!name) return;

	const cacheKey = type+":"+name;
	let val = kvsCache.get(cacheKey);
	if (!val) {
		const p = u_getKVList([type, name]);

		kvsCache.set(cacheKey, p);
		p.catch(() => kvsCache.delete(cacheKey));

		val = await p;
		if (val) {
			delete val.type;
			val[DIFF_SNAPSHOT] = structuredClone(val);
			kvsCache.set(cacheKey, val);
		}
	}
	return val;
};

const KVLIST_IGNORE_KEYS = new Set(["name", "type"]);

export const kvListSet = (value, type, name) => serialLock(value, () => doKvListSet(value, type, name));

/**
 * @param {Object} value
 * @param {string} type
 * @param {string=} [name]
 * @param {boolean=false} [_isolatedInstance]
 * @return {Promise<void>}
 */
const doKvListSet = async (value, type, name, _isolatedInstance) => {
	if (name) value.name = name;
	else name = value.name;

	const cacheKey = type+":"+name;

	let p1;
	const prev = value[DIFF_SNAPSHOT];
	let diff;
	if (prev) {
		const prevName = prev.name;
		if (prevName !== name) {
			kvsCache.delete(type+":"+prevName);
			p1 = kvListDel(type, prevName).then(() => EVENT_BUS.post(['kvs', type, 'del'], prevName));
			prev.name = name;
			diff = rep(value);
		} else {
			diff = delta(prev, value, KVLIST_IGNORE_KEYS);
			if (!diff) return;
		}
	} else {
		diff = rep(value);
	}

	const p2 = u_upsertKVList({
		type,
		name,
		...diff
	}).then(() => {
		value[DIFF_SNAPSHOT] = prev ? patch(prev, structuredClone(diff)) : structuredClone(value);
		if (_isolatedInstance) {
			const cloned = structuredClone(value);
			cloned[DIFF_SNAPSHOT] = value[DIFF_SNAPSHOT];
			kvsCache.set(cacheKey, cloned);
		} else {
			kvsCache.set(cacheKey, value);
		}
		EVENT_BUS.post(['kvs', type, 'set'], name, rep(value.meta));
	}, (e) => {
		if (e === 'EPATCH') {
			delete value[DIFF_SNAPSHOT];
			return doKvListSet(value, type, name);
		}
		throw e;
	});
	return (p1 ? Promise.all([p1, p2]) : p2);
};

export const kvListDel = (type, name) => u_deleteKVList([type, name]);

export const appendBillingLog = batched("log/insert");
export const getBillingLog = batched("log");

const queryLogs = batched(`logs`);
export const listBillingLogs = (...argList) => queryLogs(argList);

export const deleteDatabase = async () => requestBackend('database', {method: 'DELETE'});

/**
 * 计算 Blob 的 SHA-256 注意 前后端哈希函数需要统一否则会上传失败
 * @param {Blob} blob
 * @returns {Promise<string>}
 */
export const blobHash = async blob => {
	let arrayBuffer;

	if (blob.size < 1048576 * 32 && crypto.subtle) {
		// Web Crypto 好垃圾哦
		// 这时候我就怀念 Java 的手操内存了
		const buffer = await blob.arrayBuffer();
		arrayBuffer = await crypto.subtle.digest('SHA-256', buffer);
	} else {
		const hasher = new SHA256();

		const reader = blob.stream().getReader();
		while (true) {
			await sleep(0);
			const {done, value} = await reader.read();
			if (done) break;
			hasher.update(value);
		}

		arrayBuffer = hasher.digest();
	}

	return base64Encode(new Uint8Array(arrayBuffer), true);
};

const BLOB = debugSymbol("BlobValue");

function _FakeBlob(hash,obj) {this.$='BlobH';this.hash=hash;Object.assign(this, obj);}
_FakeBlob.prototype = {
	constructor: File,
	toUrl() {return remoteDBUrl+`blob/`+this.hash;},
	revokeUrl() {},
	async stream() {return (await this.blob()).stream();},
	async blob() {return this[BLOB] ??= await (await fetch(this.toUrl(), { cache: 'force-cache', integrity: 'sha256-'+this.hash }).catch(() => {throw new Error("附件 "+(this.name||this.hash)+" 丢失或损坏")})).blob();},
	async toDataURL() {return (await this.blob()).toDataURL();},
	async arrayBuffer() {return (await this.blob()).arrayBuffer();},
	async bytes() {return (await this.blob()).bytes();},
	async text() {return (await this.blob()).text();},
	/*slice(start, end, type) {
		const offset = (this._off || 0) + start;
		const override = {...this,_off: offset,_slice:true};
		if (end) override.size = end - start;
		if (type) override.type = type;
		return new _FakeBlob(this.hash,override);
	},*/
};

const u_getBlobInfo = batched("blob");
export const u_deleteBlob = batched("blob/del");

let maxBlobSize;

const uploads = new WeakMap();

/**
 * @param {File|_FakeBlob} blob
 * @return {Promise<string>}
 */
export const uploadBlob = blob => {
	const existingHash = blob.hash;
	if (existingHash) return Promise.resolve(existingHash);

	let pending = uploads.get(blob);
	if (!pending) {
		pending = uploadOnce(blob).finally(() => uploads.delete(blob));
		uploads.set(blob, pending);
	}
	return pending;
};

const uploadOnce = async blob => {
	const hash = await blobHash(blob);

	try {
		await u_getBlobInfo([hash, blob.name || '']);
	} catch (e) {
		if (e !== 'not found') throw e;

		let s = blob.name;

		if (maxBlobSize && blob.size > maxBlobSize) throw '文件 '+(s || hash)+' 过大';

		let url = remoteDBUrl+`blob/`+hash+(s ? '?name='+encodeURIComponent(s) : '');
		const headers = {
			'Content-Type': blob.type,
			'Authorization': 'Bearer '+(config.db_pat||'')
		};

		let t = blob.lastModified;
		if (t) headers['x-mtime'] = t;

		let res;
		try {
			res = await fetch(url, {
				method: 'POST',
				headers,
				body: blob
			});
		} catch {
			throw "上传失败，请检查网络";
		}
		if (!res.ok) throw await res.text();
	}

	Object.defineProperty(blob, 'hash', {value: hash});
	return hash;
};

/**
 *
 * @param {{hash: string, name: string}} obj
 * @return {Promise<Blob>}
 */
export const getBlob = async ({hash, name}) => {
	const serverData = await u_getBlobInfo([hash]).catch((e) => {
		return {
			size: -1,
			type: e
		}
	});
	if (name) serverData.name = name;
	return new _FakeBlob(hash, serverData);
};