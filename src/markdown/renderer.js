import * as fastmd from '@roj234/mdstream';
import {VOID_TAGS} from '@roj234/mdstream';

import {SafeImage} from "../components/SafeImage.jsx";
import {highlight} from "./highlight.js";
import {EVENT_BUS} from "../states.js";
import {betterObject} from "@roj234/shared/objects";
import {HTMLTagKinds} from "./markdown.js";
import {createMatcher} from "@roj234/shared/strings";
import {parseJson5} from "@roj234/stream-json";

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
 * @param {boolean} [voidTag]
 */
export const registerElementRenderer = (type, htmlGenerator, voidTag) => {
	customElementRenderer[type] = htmlGenerator;
	if (voidTag) VOID_TAGS.add(type);
	HTMLTagKinds['basic'].push(type);
}

const OBJ = Object.create(null);
const ESCAPE = 92;
const SPACE = 32;
const EQ = 61;
const QUOTE1 = 39;
const QUOTE2 = 34;

const getInnerHTML = node => {
	if (node._value) return node._value;
	if (node.nodeType === Node.TEXT_NODE) return node.textContent;
	// TODO 嵌套回退时可以考虑用 _value = node.title, __value = `![${node.title}](${encodeURI(node.src)})`
	if (node.nodeName === 'IMG' || node.classList.contains('safe-image')) return node.title;
	let html = '';
	for (const child of node.childNodes) {
		html += child.__value ?? getInnerHTML(child);
	}
	return html;
};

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

const styleHost = document.implementation.createHTMLDocument('').createElement('div');
const BAD_CSS_VALUE = /url\s*\(|image-set\s*\(|src\s*\(|@import/i;

const sanitizeStyle = cssText => {
	const style = styleHost.style;
	style.cssText = cssText;

	for (let i = style.length - 1; i >= 0; i--) {
		const prop = style[i];
		const val = style.getPropertyValue(prop);

		if (
			prop.startsWith('--') ||
			BAD_CSS_VALUE.test(val) ||
			(prop === 'position' && /^fixed$/i.test(val.trim()))
		) {
			style.removeProperty(prop);
		}
	}

	const clean = style.cssText;
	style.cssText = '';
	return clean;
};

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
	return {
		add_token(type, parser, __element_id) {
			let parent = nodes.at(-1);

			/** @type {HTMLElement} */
			let slot;

			switch (type) {
				case fastmd.DOCUMENT: return;
				case fastmd.BLOCKQUOTE:    slot = <blockquote />;break
				case fastmd.PARAGRAPH:     slot = <p />         ;break
				case fastmd.LINE_BREAK:    slot = <br />        ;break
				case fastmd.RULE:          slot = <hr />        ;break
				case fastmd.HEADING_1:     slot = <h1 />        ;break
				case fastmd.HEADING_2:     slot = <h2 />        ;break
				case fastmd.HEADING_3:     slot = <h3 />        ;break
				case fastmd.HEADING_4:     slot = <h4 />        ;break
				case fastmd.HEADING_5:     slot = <h5 />        ;break
				case fastmd.HEADING_6:     slot = <h6 />        ;break
				case fastmd.ITALIC_AST:    slot = <em />        ;break
				case fastmd.STRONG_AST:    slot = <strong />    ;break
				case fastmd.STRIKE:        slot = <s />         ;break
				case fastmd.CODE_INLINE:   slot = <kbd />      ;break
				case fastmd.RAW_URL:
				case fastmd.LINK:          slot = <a target="_blank" rel="noopener noreferrer" />;break
				case fastmd.IMAGE:
					// 并没有写错，因为 noImage 下我不会设置 src 属性
					slot = options.noImage || options.trusted ? <img referrerPolicy="no-referrer" /> : <div className="safe-image loading">
						<div className="spinner"></div>
					</div>;
					break
				case fastmd.LIST_UNORDERED:
					slot = <ul/>;
					break
				case fastmd.LIST_ORDERED:  slot = <ol />        ;break
				case fastmd.LIST_ITEM:     slot = <li />        ;break
				case fastmd.CHECKBOX:      slot = <input type="checkbox" className={"checkbox"} />; break
				case fastmd.CODE_BLOCK: // \s{4}text
				case fastmd.CODE_FENCE: // ```type\n...\n```
					slot = <code />;
					parent = parent.appendChild(
						options.noHighlight ? <pre /> :
						(<pre className="code-block">
							<div className={"sticky"} style={"top:var(--bar-height)"}>
								<div className="code-header">
									<span className="buttons">
										<button className="ri-file-copy-line ghost" data-action="copy" title="复制代码"></button>
									</span>
								</div>
							</div>
						</pre>)
					);
					break
				case fastmd.TABLE:
					slot = <table/>;
					break
				case fastmd.TABLE_ROW:
					switch (parent.children.length) {
						case 0:
							parent = parent.appendChild(<thead/>)
							break;
						case 1:
							if (parser.table_align) {
								parent.querySelectorAll("th").forEach((el, index) => {
									el.align = parser.table_align[index];
								})
							}
							parent = parent.appendChild(<tbody/>)
							break;
						default:
							parent = parent.children[1];
					}
					slot = <tr />
					break
				case fastmd.TABLE_CELL:
					slot = document.createElement(parent.parentElement?.tagName === "THEAD" ? "th" : "td")
					break;

				case fastmd.EQUATION_BLOCK:
				case fastmd.EQUATION_INLINE: slot = <math />; break;
				case fastmd.HTML_ELEMENT:
					slot = customElementRenderer[__element_id]?.() ?? document.createElement(__element_id);
				break;
				case fastmd.QUOTE: slot = <q />;
			}

			nodes.push(parent.appendChild(slot));
		},
		end_token(token_id, parser, undo) {
			const node = nodes.pop();

			if (undo) {
				node.remove();
				return getInnerHTML(node);
			}

			if (token_id === fastmd.CODE_FENCE) {
				const language = node.lang;

				const code = node._value;
				delete node._value;

				if (!options.noHighlight) {
					const render = customCodeRenderer[language] || highlight;
					render(code, language, node, true, options);
				} else if (!options.stream) {
					node.textContent = code;
				}
			}

			node.onClose?.(options);
			return node.nodeName;
		},
		add_text(text, parser) {
			const node = nodes.at(-1);
			const token = parser.tokens.at(-1);

			const markdownOriginalText = (dollar, displayMode) => {
				let text = node._value;
				if (dollar) return displayMode ? `$$\n${text}\n$$` : `$${text}$`;
				else return displayMode ? `\\[\n${text}\n\\]` : `\\(${text}\\)`;
			};

			switch (token) {
				case fastmd.IMAGE:
					this.set_attr("title", text);
					return;
				case fastmd.EQUATION_BLOCK:
				case fastmd.EQUATION_INLINE: {
					node._value = (node._value || "") + text;

					const dollar = parser.eq_dollar;
					const displayMode = token === fastmd.EQUATION_BLOCK;
					node.__value = markdownOriginalText(dollar, displayMode);

					if (!node.dataset.processed) {
						node.dataset.processed = 1;
						node.dataset.katex = 1;

						import('./katex.js').then((katex) => {
							const cleanFormula = node._value.replace(
								/\\(?:text|textbf|textit|textrm|textsf|texttt|mathrm|operatorname|hbox)\s*\{[^}]*\}|(\p{Script=Han}+)/gu,
								(m, han) => (han ? `\\text{${han}}` : m)
							);
							node.innerHTML = katex.renderToString(cleanFormula, {throwOnError: false, displayMode});
						}).catch(e => {
							let text = markdownOriginalText(dollar, displayMode);

							const errorNode = <span className="katex-error" title={"公式渲染失败:\n"+e.message.slice(19)}>{text}</span>;
							if (displayMode) node.replaceChildren(<br/>, errorNode);
							else node.replaceChildren(errorNode);
						}).finally(() => {
							delete node.dataset.processed;
						});
					}

					return;
				}
				case fastmd.CODE_FENCE: {
					const code = node._value = (node._value || "") + text;
					if (!options.stream || options.noHighlight) return;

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
		set_attr(name, value) {
			if (/^on/i.test(name)) return;

			const node = nodes.at(-1);

			if (name === fastmd.LANG && !options.noHighlight) {
				const pre = node.closest("pre.code-block");
				if (!pre) return;

				let language = value;
				let meta = OBJ;
				let idx = value.indexOf(' ');
				if (idx > 0) {
					meta = Object.create(betterObject);
					language = value.slice(0, idx);

					let tmp;
					let prevI = idx+1;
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
								} catch {}
								meta[tmp] = segment;
							}
							prevI = i+1;
							tmp = null;
						}
						if (ch === EQ && tmp == null) {
							tmp = value.slice(prevI, i);
							prevI = i+1;
						}
						if (ch === QUOTE1 || ch === QUOTE2) {
							quote = ch;
						}
					}

					pre._meta = meta;
					try {
						Object.assign(pre.dataset, meta);
					} catch {
						// 不做错误处理了
					}
				}

				const owner = pre.children[0].children[0];
				let span = owner.firstElementChild;
				if (span.className) owner.prepend(span = <span className="ellipsis" />);

				const filename = meta.name;
				if (filename) owner.lastElementChild.prepend(<button className="ri-download-2-line ghost" data-action="save" title="下载代码"></button>);
				span.innerText = filename || language;

				value = language;
				pre.setAttribute(name, value);
			}

			if (name === fastmd.HREF) {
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
				if (name === fastmd.SRC) {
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
