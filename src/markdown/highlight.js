import hljs from "/vendor/hljs/core.js";
import './highlight-theme.css';

import {ITEM_KEY, VirtualList} from "unconscious/common/VirtualList.js";
import {$cleanup} from "unconscious";
import {selectableVirtualListMixin} from "unconscious/common/selectableVirtualListMixin.js";
import {VOID_TAGS} from "@roj234/mdstream";
import json5 from "/common/json5-highlight.js";
import {inspect} from "@roj234/util-inspect";
import {patchChildren} from "/common/morphpostfix.js";
import {queueMacrotask} from "unconscious/common/queueMacrotask.js";
import {escapeHtmlAttr, escapeHtmlText} from "@roj234/shared/strings";

hljs.registerLanguage('json5', json5);

// 换成白名单
const fullStreamableLanguages = new Set(["json"/*, "xml"*/]);
const renderableLanguages = new Set(["html", "svg"]);

const light = (newCode, language) => hljs.highlight(newCode, {
	language,
	ignoreIllegals: true
});

/**
 *
 * @param {string} code
 * @param {string} language
 * @param onDone
 * @param [shouldStop]
 * @returns {(function(): void)|*}
 */
export const lightAsync = (code, language, onDone, shouldStop) => {
	const gen = hljs.highlight(code, {
		language,
		ignoreIllegals: true,
		_returnTokens: true
	});

	let cancelled = false;
	let result;

	const step = () => {
		if (cancelled || shouldStop?.()) return;

		if (!(result = gen.next()).done) {
			queueMacrotask(step);
			return;
		}

		if (!cancelled) onDone(result.value.value);
	};

	queueMacrotask(step);
	return () => { cancelled = true; };
};

export const lightSync = (newCode, language) => {
	const gen = light(newCode, language);
	let result;
	while (!(result = gen.next()).done) ;
	return result.value.value;
};

// 辅助工具：提取并修补不完整的 HTML 行
const splitMultilineHTML = (rawHtml, openTagsStack = []) => {
	const lines = rawHtml.split('\n');
	return lines.map((lineContent, index) => {
		// 1. 在行首补全之前未闭合的标签
		let prefix = openTagsStack.join('');

		// 2. 分析当前行新增的标签状态
		// 匹配 <span class="..."> 或 </span>
		const tagRegex = /<(span) class="([^"]+)">|<\/(span)>/g;
		let match;
		let currentLineHtml = lineContent;

		while ((match = tagRegex.exec(lineContent)) !== null) {
			if (match[1] === 'span') { // 开始标签
				openTagsStack.push(match[0]);
			} else if (match[3] === 'span') { // 闭合标签
				openTagsStack.pop();
			}
		}

		// 3. 在行尾补全闭合标签（逆序闭合）
		let suffix = '</span>'.repeat(openTagsStack.length);

		return prefix + currentLineHtml + suffix;
	});
};

export const tokenToLineHtml = (lineArray) => lineArray.map(line => {
	let s = '';
	line.forEach(i => {
		if (i.className) {
			s += `<span class="${escapeHtmlAttr(i.className)}">${escapeHtmlText(i.text)}</span>`;
		} else {
			s += escapeHtmlText(i.text);
		}
	});
	return s;
});

const PATCH_TEMPLATE = <template/>;

/**
 * 用高亮后的 HTML 更新 element 的内容，尽量沿用原有节点。
 *
 * 简化版 morphdom：不比较 key、不处理事件，只做「同类型就地更新，分叉处整体替换」。
 * 高亮每次都是增量重算的，前缀几乎总是不变，沿用这些节点省掉了多余的重排，
 * 也不会像 innerHTML 一样重建文本节点、打断正在流式输出的选区。
 *
 * @param {Element} element
 * @param {string} html
 */
const patchHtml = (element, html) => {
	PATCH_TEMPLATE.innerHTML = html;
	patchChildren(element, PATCH_TEMPLATE.content);
};

const getOrCreateVL = node => {
	let vl = node._vl;
	if (!vl?._wrapper) {
		vl = node._vl = new VirtualList({
			overscan: 100,
			itemKey: true,
			keyFunc: (item) => item.s,
			data: [{s: ""}],
			renderer: (item, index) => <div className={'line'} dangerouslySetInnerHTML={item.s}/>,
		});
		$cleanup(node, () => {
			vl.destroy();
			delete node._vl;
		});
	}
	return vl;
};

const heightCheckFunc = () => {
	let last = 0;
	const report = () => {
		const h = Math.max(
			document.documentElement.scrollHeight,
			document.body.scrollHeight
		);
		if (h === last) return;
		last = h;
		parent.postMessage({ type: 'aint:height', height: h }, '*');
	};

	new ResizeObserver(report).observe(document.documentElement);
	addEventListener('load', report);
	report();
};

/**
 * 语法高亮
 * @param {string} code
 * @param {string} language
 * @param {HTMLElement} node
 * @param {boolean} is_finished
 * @return {boolean}
 */
export const highlight = (code, language, node, is_finished, options) => {
	if (!code) return true;
	if (!node.className) node.className = "hljs";
	if (is_finished) node.dataset.finished = '1';

	const callback = (code) => {
		if (is_finished) {
			delete node._cache;

			const lines = code.split('\n');

			const needVirtualList = lines.length > 50;

			let virtualList;
			const installVirtualList = () => {
				virtualList = getOrCreateVL(node);
				node.replaceChildren(virtualList.dom);
				virtualList.attach(node);
				selectableVirtualListMixin(virtualList, (line) => lines[line]);
			};

			if (node.childNodes.length === 0) {
				if (needVirtualList) {
					installVirtualList();
					// noinspection JSPrimitiveTypeWrapperUsage
					virtualList.setItems(lines.map(s => ({s})));
					node.style.height = '50lh';
				} else {
					node.textContent = code;
				}
			}

			let p;
			if (language && (p = loadLanguage(language))) {
				if (renderableLanguages.has(language)) {
					const codeBlock = node.parentElement;
					const stickyBar = node.previousElementSibling;
					const codeHeader = stickyBar.firstElementChild;
					if (!options.noFrame && codeHeader.firstElementChild.dataset.name || language !== 'html' || (code.startsWith("<html") || code.startsWith("<!DOCTYPE"))) {
						codeBlock.classList.add("html-preview");

						codeHeader.className = "-bar";
						stickyBar.prepend(<div className="-tabs" role="tablist">
							<button className="btn ri-code-s-slash-line" onClick={e => {
								const self = e.target;
								self.nextElementSibling.classList.remove("active");
								self.classList.add("active");
								iframe.style.display = "none";
								node.style.display = "";
							}}>代码</button>
							<button className="btn ri-play-circle-line active" onClick={e => {
								const self = e.target;
								self.previousElementSibling.classList.remove("active");
								self.classList.add("active");
								iframe.style.display = "";
								node.style.display = "none";
							}}>预览</button>
						</div>);

						const iframe = <iframe className="-frame" sandbox="allow-scripts" srcDoc={code+`<script>(${heightCheckFunc})()</script>`+(language === 'html' ? '' : '<style>:root{color-scheme:light dark}</style>')} />;

						const hear = (e) => {
							if (e.source !== iframe.contentWindow) return;
							if (e.data?.type !== 'aint:height') return;
							//removeEventListener('message', hear);
							iframe.style.height = e.data.height + 'px';
						};

						addEventListener('message', hear);
						$cleanup(iframe, () => removeEventListener('message', hear));

						codeBlock.append(iframe);
						node.style.display = 'none';
					}
				}

				p.then(() => lightAsync(code, language, (value) => {
					if (!needVirtualList) { node.innerHTML = tokenToLineHtml(value).join('\n'); return; }
					node.style.height = '50lh';
					node._value = code;

					if (!virtualList) installVirtualList();
					// noinspection JSPrimitiveTypeWrapperUsage
					virtualList.items = tokenToLineHtml(value).map(s => ({s}));

					// 避免同步布局
					queueMacrotask(() => virtualList.scrollToBottom());
				}, () => !node.isConnected));
			} else {
				if (virtualList)
					queueMacrotask(() => virtualList.scrollToBottom());
			}
			return;
		}

		let cache = node._cache;
		if (!cache || !node._vl) {
			if (!node.isConnected) return;

			const virtualList = getOrCreateVL(node);
			node._cache = cache = { work: <span/>, pos: 0 };
			node.replaceChildren(virtualList.dom);
			virtualList.attach(node, true);
		}
		const vl = node._vl;

		let newCode = code.slice(cache.pos);
		let newHtml = lightSync(newCode, language);

		// 除去白名单内的流式语言（例如JSON），在单行内做增量 DOM 更新，不支持 subLanguage 比如 JS/CSS in HTML 因为没有上下文
		let stableHtml = (fullStreamableLanguages.has(language) || newCode.includes("\n")) && trimLastTopLevelElement(newHtml);

		const staging = cache.work;
		const syncStagingArea = () => {
			let last = vl.dom.lastElementChild;
			if (!last) {
				vl.resize();
				last = vl.dom.lastElementChild;
			}
			if (last && last.lastElementChild !== staging)
				last.append(staging);
		};
		syncStagingArea();

		success: {
			// FIXME 用新的 tokens 数组优化掉这些
			if (stableHtml) {
				for (let reduced = 1; reduced < Math.min(250, newCode.length); reduced++) {
					const testLength = newCode.length - reduced;
					// 尽可能长的匹配字符串
					// 二分可以得到近似结果，但事实上不是线性关系，所以得不到精确结果
					const testHtml = lightSync(newCode.slice(0, testLength), language);

					// 后续依赖，如 'a(' 的 a 被高亮为函数但 '(' 本身不高亮
					if (!testHtml.startsWith(stableHtml)) break;

					if (testHtml === stableHtml) {
						const lines = splitMultilineHTML(testHtml);

						vl.items.at(-1).s += lines.shift();
						vl.items.push(...lines.map(i => ({s:i})));
						vl.render();
						syncStagingArea();

						cache.pos += testLength;

						newHtml = newHtml.slice(stableHtml.length);
						break success;
					}
				}
			}

			// 强制换行，避免长文本行性能崩溃
			if (newCode.length > 500) {
				syncStagingArea();

				const sumHtml = vl.items.at(-1).s += newHtml;
				staging.insertAdjacentHTML("beforebegin", newHtml);
				const dom = vl.getValue(vl.items.length-1);
				if (dom) dom[ITEM_KEY] = sumHtml; // 更新虚拟列表内的key

				cache.pos += newCode.length;
				newHtml = '';
			}
		}

		// 动态部分：只重建变化的那部分，其余节点原地保留（避免打断流式输出时的选区）
		if (staging._html !== newHtml) {
			patchHtml(staging, newHtml);
			staging._html = newHtml;
		}
		vl.scrollTo(node.scrollHeight);
	};

	if (!is_finished && !hljs.getLanguage(language)) {
		if (!node.dataset.processed) {
			const onload = loadLanguage(language);
			if (onload) {
				node.dataset.processed = '1';
				onload.then((langName) => {
					language = langName;
					if (!is_finished) code = node._value || node.textContent;
					is_finished |= node.dataset.finished;

					delete node.dataset.finished;
					delete node.dataset.processed;
					callback(code);
				});
			} else {
				if (is_finished) callback(code);
			}
		}

		return true;
	} else {
		callback(code);
	}
};

/**
 * 自适应JSON语法高亮 带格式化 调试用途
 * @param {any} obj
 * @param {number} maxChars 返回文本最大长度
 * @param {number} maxStringLen 单个字符串最大长度
 * @return {string}
 */
export const highlightJsonLike = (obj, maxChars = 10000, maxStringLen = 1000) => {
	let str = obj && typeof obj !== 'string' ? "/* 原始对象 */ " : "";

	try {
		if (typeof obj === 'string' && (obj[0] === '[' || obj[0] === '{')) {
			obj = JSON.parse(obj, (key, value) => {
				if (typeof value === 'string' && value.length > maxStringLen) {
					return value.slice(0, maxStringLen) + "... 与 " + (value.length - maxStringLen) + " 额外字符";
				}
				return value;
			});
		}
		if (typeof obj === 'object') str += inspect(obj);
		else str += obj;
	} catch {
		str += String(obj) || "/* 空字符串 */";
	}

	if (str.length > maxChars) str = str.slice(0, maxChars) + "\n/* 与 " + (str.length - maxChars) + " 额外字符 */";

	return lightSync(str, 'json5');
};

/**
 *
 * @param {string} originalHtml
 * @return {string|false}
 */
const trimLastTopLevelElement = originalHtml => {
	//if (typeof originalHtml !== 'string') return false;

	// 纯文本
	const lastTag = originalHtml.lastIndexOf('>') + 1;
	if (!lastTag) return '';

	// 尾部文本
	const trailer = originalHtml.slice(lastTag);
	if (trailer.trim()) {
		if (!trailer.includes('<'))
			return originalHtml.slice(0, lastTag);

		console.error("未闭合的标签", trailer);
		return false;
	}

	const tagRegex = /^<\/?([a-zA-Z][a-zA-Z0-9-]*).*?\/?>/;
	const tagStack = [];
	let i = originalHtml.length;

	while (true) {
		const prev = originalHtml.lastIndexOf('<', i-1);
		if (prev < 0) {
			console.error("未打开的标签", tagStack[tagStack.length-1]);
			return false;
		}

		const match = tagRegex.exec(originalHtml.slice(prev, i));
		if (!match) {
			console.error("非法的标签", originalHtml.slice(prev, i));
			return false;
		}
		i = prev;

		const [m, tagName] = match;
		if (m.startsWith("</")) {
			// closing
			tagStack.push(tagName);
		} else {
			if (!VOID_TAGS.has(tagName) && !m.endsWith("/>")) {
				const expectedTag = tagStack.pop();
				if (expectedTag !== tagName) {
					console.error("不匹配的标签", expectedTag, tagName);
					return false;
				}
			}

			if (tagStack.length === 0) break;
		}
	}

	return originalHtml.slice(0, i);
};

/**
 * 加载语言
 * @param {string} languageName
 * @param {boolean} [simulate]
 * @return {null | Promise<string>}
 */
export const loadLanguage = (languageName, simulate) => {
	const initial_id = languageName;
	let asyncLoader;

	for(;;) {
		if (hljs.getLanguage(languageName)) {
			if (initial_id !== languageName)
				hljs.registerAliases([initial_id], {languageName});
			return Promise.resolve(languageName);
		}

		asyncLoader = LANGUAGES[languageName];
		if (typeof asyncLoader !== 'string') {
			if (typeof asyncLoader !== 'function') return asyncLoader;
			if (simulate) return Promise.resolve(languageName);

			let promise = asyncLoader().then(async m => {
				hljs.registerLanguage(languageName, m.default);
				return languageName;
			});
			LANGUAGES[languageName] = promise;

			const dep = DEPS[languageName];
			if (dep) promise = Promise.all([promise, ...dep.map(x => loadLanguage(x))]).then(() => languageName);

			LANGUAGES[languageName] = promise;
			return promise;
		}
		languageName = asyncLoader;
	}
};

//region 程序生成，勿动
const DEPS = {
	asciidoc: ['xml'],
	shell: ['bash'],
	mojolicious: ['xml', 'perl'],
	"vbscript-html": ['xml', 'vbscript'],
	twig: ['xml'],
	handlebars: ['xml'],
	dust: ['xml'],
	javascript: ['xml', 'css', 'graphql'],
	django: ['xml'],
	perl: ['mojolicious'],
	xquery: ['xml'],
	qml: ['xml'],
	pgsql: [
		'pgsql',
		'perl',
		'python',
		'tcl',
		'r',
		'lua',
		'java',
		'php',
		'ruby',
		'bash',
		'scheme',
		'xml',
		//'json'
	],
	dart: ['markdown'],
	dockerfile: ['bash'],
	xml: ['css', 'javascript'],
	tap: ['yaml'],
	markdown: ['xml'],
	typescript: ['xml', 'css', 'graphql'],
	nix: ['markdown'],
	erb: ['xml'],
	haml: ['ruby'],
	yaml: ['ruby'],
};
const LANGUAGES = {
	// extension
	"hpp": "cpp",
	"cc": "cpp",
	"cuda": "cpp",
	"h": "c",
	"rb": "ruby",
	"rs": "rust",
	'mjs': 'javascript',
	'cjs': 'javascript',
	"jsonl": "json",
	"vue": "xml",
	"ps1": "powershell",

	"asp": "vbscript-html",
	"aspx": "asp",
	"abnf": () => import('highlight.js/lib/languages/abnf'),
	"accesslog": () => import('highlight.js/lib/languages/accesslog'),
	"apache": () => import('highlight.js/lib/languages/apache'),
	"apacheconf": "apache",
	"arduino": () => import('highlight.js/lib/languages/arduino'),
	"armasm": () => import('highlight.js/lib/languages/armasm'),
	"asciidoc": () => import('highlight.js/lib/languages/asciidoc'),
	"adoc": "asciidoc",
	"awk": () => import('highlight.js/lib/languages/awk'),
	"bash": () => import('highlight.js/lib/languages/bash'),
	"sh": "bash",
	"bnf": () => import('highlight.js/lib/languages/bnf'),
	"c": () => import('highlight.js/lib/languages/c'),
	"clojure": () => import('highlight.js/lib/languages/clojure'),
	"cmake": () => import('highlight.js/lib/languages/cmake'),
	"coq": () => import('highlight.js/lib/languages/coq'),
	"cpp": () => import('highlight.js/lib/languages/cpp'),
	"csharp": () => import('highlight.js/lib/languages/csharp'),
	"cs": "csharp",
	"css": () => import('highlight.js/lib/languages/css'),
	"d": () => import('highlight.js/lib/languages/d'),
	"dart": () => import('highlight.js/lib/languages/dart'),
	"diff": () => import('highlight.js/lib/languages/diff'),
	"patch": "diff",
	"django": () => import('highlight.js/lib/languages/django'),
	"jinja": "django",
	"dns": () => import('highlight.js/lib/languages/dns'),
	"dockerfile": () => import('highlight.js/lib/languages/dockerfile'),
	"docker": "dockerfile",
	"dos": () => import('highlight.js/lib/languages/dos'),
	"bat": "dos",
	"cmd": "dos",
	"batch": "dos",
	"dts": () => import('highlight.js/lib/languages/dts'),
	"ebnf": () => import('highlight.js/lib/languages/ebnf'),
	"elixir": () => import('highlight.js/lib/languages/elixir'),
	"elm": () => import('highlight.js/lib/languages/elm'),
	"erb": () => import('highlight.js/lib/languages/erb'),
	"erlang": () => import('highlight.js/lib/languages/erlang'),
	"fortran": () => import('highlight.js/lib/languages/fortran'),
	"fsharp": () => import('highlight.js/lib/languages/fsharp'),
	"glsl": () => import('highlight.js/lib/languages/glsl'),
	"go": () => import('highlight.js/lib/languages/go'),
	"golang": "go",
	"gradle": () => import('highlight.js/lib/languages/gradle'),
	"graphql": () => import('highlight.js/lib/languages/graphql'),
	"gql": "graphql",
	"groovy": () => import('highlight.js/lib/languages/groovy'),
	"haml": () => import('highlight.js/lib/languages/haml'),
	"handlebars": () => import('highlight.js/lib/languages/handlebars'),
	"haskell": () => import('highlight.js/lib/languages/haskell'),
	"hs": "haskell",
	"haxe": () => import('highlight.js/lib/languages/haxe'),
	"hx": "haxe",
	"http": () => import('highlight.js/lib/languages/http'),
	"ini": () => import('highlight.js/lib/languages/ini'),
	"toml": "ini",
	"java": () => import('highlight.js/lib/languages/java'),
	"jsp": "java",
	"javascript": () => import('highlight.js/lib/languages/javascript'),
	"js": "javascript",
	"jsx": "javascript",
	//"json": () => import('highlight.js/lib/languages/json'),
	"jsonc": "json",
	"julia": () => import('highlight.js/lib/languages/julia'),
	"kotlin": () => import('highlight.js/lib/languages/kotlin'),
	"kt": "kotlin",
	"kts": "kotlin",
	"latex": () => import('highlight.js/lib/languages/latex'),
	"tex": "latex",
	"less": () => import('highlight.js/lib/languages/less'),
	"lisp": () => import('highlight.js/lib/languages/lisp'),
	"llvm": () => import('highlight.js/lib/languages/llvm'),
	"lua": () => import('highlight.js/lib/languages/lua'),
	"makefile": () => import('highlight.js/lib/languages/makefile'),
	"make": "makefile",
	"markdown": () => import('highlight.js/lib/languages/markdown'),
	"md": "markdown",
	"matlab": () => import('highlight.js/lib/languages/matlab'),
	"mojolicious": () => import('highlight.js/lib/languages/mojolicious'),
	"nginx": () => import('highlight.js/lib/languages/nginx'),
	"nginxconf": "nginx",
	"nix": () => import('highlight.js/lib/languages/nix'),
	"nixos": "nix",
	"objectivec": () => import('highlight.js/lib/languages/objectivec'),
	"mm": "objectivec",
	"objc": "objectivec",
	"ocaml": () => import('highlight.js/lib/languages/ocaml'),
	"ml": "ocaml",
	"perl": () => import('highlight.js/lib/languages/perl'),
	"pgsql": () => import('highlight.js/lib/languages/pgsql'),
	"postgres": "pgsql",
	"postgresql": "pgsql",
	"php": () => import('highlight.js/lib/languages/php'),
	"powershell": () => import('highlight.js/lib/languages/powershell'),
	"pwsh": "powershell",
	"ps": "powershell",
	"processing": () => import('highlight.js/lib/languages/processing'),
	"pde": "processing",
	"prolog": () => import('highlight.js/lib/languages/prolog'),
	"properties": () => import('highlight.js/lib/languages/properties'),
	"protobuf": () => import('highlight.js/lib/languages/protobuf'),
	"proto": "protobuf",
	"puppet": () => import('highlight.js/lib/languages/puppet'),
	"pp": "puppet",
	"python": () => import('highlight.js/lib/languages/python'),
	"py": "python",
	"qml": () => import('highlight.js/lib/languages/qml'),
	"qt": "qml",
	"r": () => import('highlight.js/lib/languages/r'),
	"ruby": () => import('highlight.js/lib/languages/ruby'),
	"rust": () => import('highlight.js/lib/languages/rust'),
	"sas": () => import('highlight.js/lib/languages/sas'),
	"scala": () => import('highlight.js/lib/languages/scala'),
	"scheme": () => import('highlight.js/lib/languages/scheme'),
	"scss": () => import('highlight.js/lib/languages/scss'),
	"shell": () => import('highlight.js/lib/languages/shell'),
	"smali": () => import('highlight.js/lib/languages/smali'),
	"sql": () => import('highlight.js/lib/languages/sql'),
	"stylus": () => import('highlight.js/lib/languages/stylus'),
	"swift": () => import('highlight.js/lib/languages/swift'),
	"tcl": () => import('highlight.js/lib/languages/tcl'),
	"thrift": () => import('highlight.js/lib/languages/thrift'),
	"twig": () => import('highlight.js/lib/languages/twig'),
	"typescript": () => import('highlight.js/lib/languages/typescript'),
	"ts": "typescript",
	"tsx": "typescript",
	"vbnet": () => import('highlight.js/lib/languages/vbnet'),
	"vb": "vbnet",
	"vbscript-html": () => import('highlight.js/lib/languages/vbscript-html'),
	"vbscript": () => import('highlight.js/lib/languages/vbscript'),
	"vbs": "vbscript",
	"verilog": () => import('highlight.js/lib/languages/verilog'),
	"vhdl": () => import('highlight.js/lib/languages/vhdl'),
	"vim": () => import('highlight.js/lib/languages/vim'),
	"wasm": () => import('highlight.js/lib/languages/wasm'),
	"x86asm": () => import('highlight.js/lib/languages/x86asm'),
	"xml": () => import('highlight.js/lib/languages/xml'),
	"html": "xml",
	"svg": "xml",
	"yaml": () => import('highlight.js/lib/languages/yaml'),
	"yml": "yaml",
};
//endregion