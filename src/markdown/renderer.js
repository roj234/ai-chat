import * as T from '@roj234/mdstream';

import {SafeImage} from "../components/SafeImage.jsx";
import {highlight} from "./highlight.js";
import {EVENT_BUS} from "../states.js";
import {betterObject} from "@roj234/shared/objects";
import {HTMLTagWhitelist, mdParserDefaults} from "./markdown.js";
import {createMatcher} from "@roj234/shared/strings";
import {parseJson5} from "@roj234/stream-json";
import {showToast} from "../components/Layer.js";
import {prettyError} from "../utils/utils.js";

const customCodeRenderer = Object.create(null);
const customElementRenderer = Object.create(null);
/**
 *
 * @param {string} type
 * @param {function(code: string, language: string, node: HTMLElement, is_finished: boolean, context: AiChat.MarkdownRendererOptions): void} htmlGenerator
 */
export const registerCodeBlockRenderer = (type, htmlGenerator) => customCodeRenderer[type] = htmlGenerator;
/**
 *
 * @param {string} type
 * @param {function(): HTMLElement} htmlGenerator
 * @param {boolean | {block?: boolean, void?: boolean, rawText?: boolean, noParagraph?: boolean}} [options]
 */
export const registerElementRenderer = (type, htmlGenerator, options = {}) => {
	customElementRenderer[type] = htmlGenerator;
	if (typeof options === 'boolean') options = {void: options};
	if (options.rawText) mdParserDefaults.rawText.add(type);
	else {
		if (options.void) mdParserDefaults.voidTags.add(type);
		if (options.noParagraph) mdParserDefaults.noParagraphTags.add(type);
		if (options.noParagraph || options.block) mdParserDefaults.blockTags.add(type);
	}

	HTMLTagWhitelist.push(type);
}

const OBJ = Object.create(null);
const ESCAPE = 92;
const SPACE = 32;
const EQ = 61;
const QUOTE1 = 39;
const QUOTE2 = 34;

const allowedAttributes = createMatcher([
	'class','style','title','lang','dir','align','width','height',
	'start','checked','open','colspan','rowspan','scope','reversed','value',
	'alt',
	/^data-/,
]);

const SAFE_SCHEMES_A = createMatcher(['http:', 'https:', 'file:', /^aint-/]);
const SAFE_SCHEMES_IMG = new Set(['blob:', 'data:']);

const isSafeHref = (value, img) => {
	try {
		const url = new URL(value, document.baseURI);
		const protocol = url.protocol;
		if (SAFE_SCHEMES_A(protocol) || (img && SAFE_SCHEMES_IMG.has(protocol)))
			return url;
	} catch {}
	return false;
};

const styleSanitizer = document.implementation.createHTMLDocument('').createElement('div').style;
const BAD_CSS_VALUE = /url\s*\(|image-set\s*\(|src\s*\(/i;

const sanitizeStyle = cssText => {
	styleSanitizer.cssText = cssText;

	for (let i = styleSanitizer.length - 1; i >= 0; i--) {
		const prop = styleSanitizer[i];
		const val = styleSanitizer.getPropertyValue(prop);

		if (
			prop.startsWith('--') ||
			BAD_CSS_VALUE.test(val) ||
			(prop === 'position' && /^fixed$/i.test(val.trim()))
		) {
			styleSanitizer.removeProperty(prop);
		}
	}

	return styleSanitizer.cssText;
};

const E = tag => document.createElement(tag);

export function parsePreMeta(value) {
	let meta;
	let language = value;
	let idx = value.indexOf(' ');
	if (idx > 0) {
		meta = Object.create(betterObject);
		language = value.slice(0, idx);

		let tmp;
		let prevI = idx + 1;
		let quote = 0;
		for (let i = prevI; i <= value.length; i++) {
			const ch = value.charCodeAt(i);
			if (quote) {
				if (ch === quote) {
					quote = 0;
				} else {
					if (ch === ESCAPE) i++;
				}
				continue;
			}
			if (ch === SPACE || isNaN(ch)) {
				let segment = value.slice(prevI, i);
				if (null == tmp) {
					if (segment) meta[segment] = true;
				} else {
					try {
						const ch = segment.charCodeAt(0);
						if (ch === QUOTE1 || ch === QUOTE2) {
							segment = parseJson5(segment);
						}
					} catch {
					}
					meta[tmp] = segment;
				}
				prevI = i + 1;
				tmp = null;
			}
			if (ch === EQ && tmp == null) {
				tmp = value.slice(prevI, i);
				prevI = i + 1;
			}
			if (ch === QUOTE1 || ch === QUOTE2) {
				quote = ch;
			}
		}
	}

	return {meta, language};
}

/**
 * @param {HTMLElement} root
 * @param {AiChat.MarkdownRendererOptions} options
 * @return {import("@roj234/mdstream").Renderer}
 */
export function createMarkdownRenderer(root, options = {}) {
	/**
	 * @type {HTMLElement[]}
	 */
	const nodes = [root];
	let alt;
	return {
		get currentNode() { return nodes.at(-1); },
		beginToken(type, marker) {
			// The image label is plain text. Give each nested candidate its own
			// buffer so an undo never creates or loads a detached DOM subtree.
			if (alt) { alt.push(''); return; }
			let parent = nodes.at(-1);

			/** @type {HTMLElement} */
			let slot;

			switch (type) {
				case T.DOCUMENT: return;
				case T.BLOCKQUOTE:  slot = <blockquote />;break
				case T.PARAGRAPH:   slot = <p />         ;break
				case T.LINE_BREAK:  slot = <br />        ;break
				case T.RULE:        slot = <hr />        ;break
				case T.HEADING_1:   slot = <h1 />        ;break
				case T.HEADING_2:   slot = <h2 />        ;break
				case T.HEADING_3:   slot = <h3 />        ;break
				case T.HEADING_4:   slot = <h4 />        ;break
				case T.HEADING_5:   slot = <h5 />        ;break
				case T.HEADING_6:   slot = <h6 />        ;break
				case T.EMPHASIS:    slot = <em />        ;break
				case T.STRONG:      slot = <strong />    ;break
				case T.STRIKE:      slot = <s />         ;break
				case T.CODE_INLINE: slot = <kbd />       ;break
				case T.RAW_URL:
				case T.LINK:        slot = <a target="_blank" rel="noopener noreferrer" />;break
				case T.IMAGE:
					alt = [''];
					// 并没有写错，因为 noImage 下我不会设置 src 属性
					slot = options.noImage || options.trusted ? <img referrerPolicy="no-referrer" /> : <div className="safe-image loading">
						<div className="spinner"></div>
					</div>;
					break
				case T.LIST_UNORDERED: slot = <ul/> ;break
				case T.LIST_ORDERED:   slot = <ol />;break
				case T.LIST_ITEM:      slot = <li />;break
				case T.CHECKBOX:       slot = <input type="checkbox" className={"checkbox"} />; break
				case T.CODE_BLOCK: // \s{4}text
				case T.CODE_FENCE: // ```type\n...\n```
					slot = <code />;
					parent = parent.appendChild(
						options.noHighlight ? <pre /> :
						(<pre className="code-block">
							<div className={"sticky"} style={"top:var(--bar-height)"}>
								<div className="code-header">
									<span className="buttons">
										<button className="ri-file-copy-line ghost" data-action="copy" title="复制代码" />
									</span>
								</div>
							</div>
						</pre>)
					);
					break
				case T.TABLE:slot = <table />;break;
				case T.TABLE_ROW:
					switch (parent.children.length) {
						case 0: parent = parent.appendChild(<thead/>); break;
						case 1: parent = parent.appendChild(<tbody/>); break;
						default: parent = parent.children[1];
					}
					slot = <tr />
				break
				case T.TABLE_CELL:slot = E(parent.parentElement?.tagName === "THEAD" ? "th" : "td");break;

				case T.EQUATION_BLOCK:
				case T.EQUATION_INLINE:
					slot = <math display={type === T.EQUATION_BLOCK ? 'block' : null} />;
					slot._marker = marker;
				break;
				case T.HTML_ELEMENT:slot = customElementRenderer[marker]?.() ?? E(marker);break;
				case T.QUOTE: slot = <q />; break;
			}

			if (slot.tagName === 'TABLE') {
				parent = parent.appendChild(<div className="table-scroll" />);
			}

			nodes.push(parent.appendChild(slot));
		},
		discardToken(type, distance) {
			if (alt) {
				if (alt.length > 1) { alt.pop(); return; }
				alt = undefined;
			}
			if (distance !== undefined) {
				// Unwrap the paragraph without dropping its open HTML descendants.
				const [wrapper] = nodes.splice(-1 - distance, 1);
				while (wrapper.firstChild) wrapper.before(wrapper.firstChild);
				wrapper.remove();
				return;
			}
			const node = nodes.pop();
			const parent = node.parentElement;
			node.remove();
			// The section wrapper is created by this renderer, not the parser.
			if (type === T.TABLE_ROW && !parent.childElementCount) parent.remove();
		},
		commitToken(type) {
			if (alt) {
				if (alt.length > 1) {
					const text = alt.pop();
					alt[alt.length - 1] += text;
					return;
				}
				alt = undefined;
			}
			const node = nodes.pop();

			if (type === T.CODE_FENCE && !options.noHighlight) {
				const language = node.lang;
				const code = node._value ?? '';
				delete node._value;
				const render = customCodeRenderer[language] || highlight;
				render(code, language, node, true, options);
			}

			if (type === T.EQUATION_BLOCK || type === T.EQUATION_INLINE) {
				node.dataset.finished = 1;
				node._parser?.end();
				delete node._parser;
			}

			node.onClose?.(options);
		},
		append(text, token) {
			if (alt) { alt[alt.length - 1] += text; return; }
			const node = nodes.at(-1);
			switch (token) {
				case T.EQUATION_BLOCK:
				case T.EQUATION_INLINE: {
					const currentValue = node._value = (node._value || "") + text;

					const marker = node._marker;
					const closing = marker === '\\(' ? '\\)' : marker === '\\[' ? '\\]' : marker;
					node.dataset.latex = marker + currentValue + closing;

					if (!node.dataset.processed) {
						node.dataset.processed = 1;

						import('./latex.js').then((latex) => {
							node.replaceChildren();
							const parser = latex.createDOMParser(node, { display: token === T.EQUATION_BLOCK });
							const finished = node.dataset.finished;
							parser[finished ? 'end' : 'write'](node._value);
							if (!finished) node._parser = parser;
						}, err => showToast("公式渲染器加载失败\n"+prettyError(err), 'error'));
					}

					const parser = node._parser;
					if (parser) parser.write(text);
					else node.textContent = currentValue;

					return;
				}
				case T.CODE_FENCE: {
					if (options.noHighlight) break;
					const code = node._value = (node._value || "") + text;
					if (!options.stream) return;

					let language = node.lang;
					const ccr = customCodeRenderer[language];
					if (ccr) {
						if (ccr(code, language, node, false, options)) {
							break;
						} else {
							return;
						}
					}

					if (highlight(code, language, node)) break;
					return;
				}
			}

			const lastChild = node.lastChild;
			if (lastChild?.nodeType !== Node.TEXT_NODE) node.appendChild(new Text(text));
			else lastChild.appendData(text);
		},
		attr(name, value) {
			if (/^on|empty-line/i.test(name) || alt?.length > 1) return;
			if (alt && name === T.SRC) {
				this.attr('alt', alt[0]);
				if (!nodes.at(-1).hasAttribute('title')) this.attr('title', alt[0]);
			}

			const node = nodes.at(-1);

			if (name === T.LANG && !options.noHighlight) {
				const pre = node.closest("pre.code-block");
				if (!pre) return;

				let {meta, language} = parsePreMeta(value);
				if (meta) {
					pre._meta = meta;
					try {
						Object.assign(pre.dataset, meta);
					} catch {
						// 不做错误处理了
					}
				} else {
					meta = OBJ;
				}

				if (/^te?xt$/i.test(language)) language = '';

				const owner = pre.children[0].children[0];
				let span = owner.firstElementChild;
				if (span.className) owner.prepend(span = <span className="ellipsis" />);

				const filename = meta.name;
				if (filename) owner.lastElementChild.prepend(<button className="ri-download-2-line ghost" data-action="save" title="下载代码"></button>);

				if (!(span.innerText = filename || language)) {
					span.remove();
					return;
				}

				value = language;
				pre.setAttribute(name, value);
			}

			if (name === T.HREF) {
				const safeHref = isSafeHref(value);
				if (!safeHref) return;

				if (value[0] !== '#') {
					const isRemote = safeHref.origin !== 'file://' && safeHref.origin !== location.origin;
					if (isRemote) {
						const scheme = safeHref.protocol.slice(0, -1);
						if (!options.external && (scheme !== 'http' && scheme !== 'https') && EVENT_BUS.post(['mdURI', scheme], value, node, options)) return;

						node.target = "_blank";
						node.rel = "noopener noreferrer";
						node.prepend(<i className="ri-external-link-line" />);
					} else if (!options.external) {
						node.style.cursor = 'pointer';
						node.addEventListener('click', () => EVENT_BUS.post(['viewFile'], (options.base||'')+value, node, options.fs));
						return;
					}
				}
			} else if (!options.trusted) {
				if (name === T.SRC) {
					const safeHref = isSafeHref(value, true);
					if (!safeHref || options.noImage) return;

					const isRemote = safeHref.origin !== 'null' && safeHref.origin !== location.origin;
					if (node.classList.contains('safe-image') || (isRemote && node.tagName === 'IMG')) {
						const dom = <SafeImage fs={options.fs} src={isRemote ? value : (options.base||'')+value} title={node.title} external={options.external} />;
						nodes[nodes.length - 1] = dom;
						node.replaceWith(dom);
						return;
					}
				}
				else if (name === "style") {
					value = sanitizeStyle(value);
					if (!value) return;
				}
				else if (!allowedAttributes(name) && !node.tagName.includes('-')) return;
			}

			const filter = options.attrFilter;
			if (filter && null == (value = filter(node, name, value))) return;

			node.setAttribute(name, value);
		}
	}
}
