import {$cleanup, $unwatch, $watch, unconscious} from "unconscious";
import {BLOCK_TAGS, createMarkdownParser, NO_PARAGRAPH_TAGS, RAW_TEXT_TAGS, VOID_TAGS} from "@roj234/mdstream";
import {queueMacrotask} from "unconscious/common/queueMacrotask.js";
import {copyWithAnimation, downloadFile, errorBlock} from "../utils/utils.js";
import {createMarkdownRenderer} from "./renderer.js";
import {EVENT_BUS} from "../states.js";

import "./markdown.css";
import {showToast} from "../components/Layer.js";

export const mdParserDefaults = {
	allowedTags: [
		"details", "summary",
		"b", "i", "u", "p", "br", "em", "kbd", "q", "strong", "code", "ruby", "rp", "rt", "sup", "sub", "small", "center",
		"h1", "h2", "h3", "h4", "h5", "h6",
		"table", "th", "tr", "td", "thead", "tbody", "pre",
		"ul", "ol", "li",
		"section",  "div", "span", "hr", "mark",
		"img", "a",
	],
	blockTags: new Set(BLOCK_TAGS), voidTags: new Set(VOID_TAGS),
	rawText: new Set(RAW_TEXT_TAGS), noParagraphTags: new Set(NO_PARAGRAPH_TAGS),
	quotedText: true,
	preserveLineBreaks: true,
	allowNestedBacktickFences: true
};
export const HTMLTagWhitelist = mdParserDefaults.allowedTags;

const SLICE_PER_FRAME = 10000;

/**
 *
 * @param {HTMLElement} container
 * @param {string} md
 * @param {import("@roj234/mdstream").ParserOptions & AiChat.MarkdownRendererOptions} options
 * @param {Function} [callback]
 */
export const renderMarkdownToElement = (container, md, options = {}, callback) => {
	options = {...mdParserDefaults, ...options};
	let renderer = createMarkdownRenderer(container, options);
	renderer = EVENT_BUS.decorate(['mdRender'], renderer, options, container);
	const parser = createMarkdownParser(renderer, options);

	let i = 0;
	const chunkedRender = () => {
		parser.write(md.slice(i, i += SLICE_PER_FRAME));
		if (i >= md.length) {
			parser.end();
			callback?.();
		} else {
			queueMacrotask(chunkedRender);
		}
	};
	chunkedRender();
	return container;
};

const relayoutNodes = el => {
	let result = '';
	for (const node of el.childNodes) {
		if (node.nodeType === Node.TEXT_NODE) {
			result += node.textContent;
		} else if (node.nodeType === Node.ELEMENT_NODE) {
			result += relayoutNodes(node);
			if (/^(P|DIV|LI|H[1-6]|BLOCKQUOTE|TR|PRE|TABLE)$/.test(node.tagName)) {
				result += '\n';
			}
		}
	}
	return result;
};

/**
 *
 * @param {string} md
 * @param {boolean} [plaintext=false]
 * @param {import("@roj234/mdstream").ParserOptions & AiChat.MarkdownRendererOptions} [options]
 * @return {string}
 */
export const renderMarkdownToString = (md, plaintext, options) => {
	const root = <div />;

	const renderer = createMarkdownRenderer(root, {
		noHighlight: true,
		noImage: true,
		...options
	});
	const parser = createMarkdownParser(renderer, {
		...mdParserDefaults,
		quotedText: false,
		...options
	});
	parser.write(md);
	parser.end();

	return plaintext ? relayoutNodes(root) : root.innerHTML;
};

const LANGUAGE_TO_EXT = {
	javascript: 'js',
	typescript: 'ts',
	python: 'py',
	csharp: 'cs',
	rust: 'rs',
	ruby: 'rb',
	kotlin: 'kt',
	markdown: 'md',
	batch: 'bat',
	bash: 'sh',
	shell: 'sh',
	powershell: 'ps1',
	objectivec: 'mm',
	text: 'txt',
	mermaid: 'txt'
};

export {registerCodeBlockRenderer} from './renderer.js';

export const copyCodeEventHandler = (e) => {
	const btn = e.target.closest(".code-block button[data-action]");
	if (!btn) return;

	const code = btn.closest('.sticky').nextElementSibling;
	switch (btn.dataset.action) {
		case "copy": {
			copyWithAnimation(code._value || code.textContent, btn);
		}
		break;
		case "save": {
			const span = btn.parentElement.previousElementSibling;
			const filename = btn.closest('pre').dataset.name || null;
			const lang = span.innerHTML.toLowerCase();

			const file = new (filename?File:Blob)([code._value || code.textContent], filename);
			downloadFile(file, LANGUAGE_TO_EXT[lang] ?? lang);
		}
		break;
	}
};

/**
 *
 * @param {HTMLElement} output
 * @param [options]
 * @return {import("@roj234/mdstream").Parser}
 */
export const createStreamingMarkdownParser = (output, options) => {
	const opt = {...mdParserDefaults, stream: true, ...options};
	let renderer = createMarkdownRenderer(output, opt);
	renderer = EVENT_BUS.decorate(['mdRender'], renderer, opt, output);
	return createMarkdownParser(renderer, opt);
};

/**
 * @param {() => string} getText
 * @param {Partial<AiChat.MarkdownRendererOptions & {
 *   signal?: import("unconscious").Reactive<number>
 * }>} [options]
 * @param {HTMLElement} [container]
 * @return {HTMLElement}
 */
export const createMarkdownWidget = (getText, options, container) => {
	container ??= <div className="md"/>;

	const signal = options.signal;
	if (signal && unconscious(signal)) {
		const createParser = () => {
			const parser = createStreamingMarkdownParser(container, options);
			const DSL = options.DSL;
			if (DSL) parser.write('```' + DSL + '\n');
			return parser;
		};

		let parser = createParser();

		let parent;
		let source = '';
		let pos = 0;
		let lastRevision = unconscious(signal);
		let scheduled = false;
		let paused = false;
		let raf;

		const checkOpen = e => {
			if ((paused = !parent.open)) {
				cancelAnimationFrame(raf);
				// 阻止后续更新
				scheduled = true;
			} else {
				flush();
			}
		};

		const stop = () => {
			parent?.removeEventListener('toggle', checkOpen);
			$unwatch(signal, schedule);
			cancelAnimationFrame(raf);
			scheduled = true;
		};

		const flush = () => {
			const prevPos = pos;
			pos = Math.min(pos + SLICE_PER_FRAME, source.length);

			try {
				parser.write(source.slice(prevPos, pos));
			} catch (e) {
				console.error(e);
				container.append(errorBlock(e, 'Markdown渲染出错'));
				stop();
				return;
			}

			scheduled = pos < source.length;
			if (scheduled) raf = requestAnimationFrame(flush);
			else if (lastRevision === 0) {
				parser.end();
				stop();
			}
		}

		const schedule = () => {
			if (!parent && (parent = container.parentElement)) {
				const details = parent.closest('details');
				if (details) {
					parent = details;
					details.addEventListener('toggle', checkOpen);
					checkOpen();
				}
			}

			const next = getText();
			const rev = unconscious(signal);

			// 只比较已经送入 parser 的前缀，未渲染的尾部可以直接替换。
			const limit = Math.min(pos, next.length);
			let keep = limit;

			if (lastRevision !== rev) {
				keep = 0;
				while (keep < limit && source.charCodeAt(keep) === next.charCodeAt(keep)) keep++;
			}

			const count = pos - keep;
			if (count > 0) {
				if (parser.rewind(count)) {
					if (import.meta.env.DEV) showToast("回退 "+count+" 字符成功");

					pos = keep;
				} else {
					if (import.meta.env.DEV) showToast("回退 "+count+" 字符失败");

					pos = 0;
					container.replaceChildren();
					parser = createParser();
				}
			}

			source = next;
			lastRevision = rev;

			if (!scheduled) flush();
		};

		$watch(signal, schedule);
		$cleanup(container, stop);
		return container;
	} else {
		return renderMarkdownToElement(container, getText(), options);
	}
};
