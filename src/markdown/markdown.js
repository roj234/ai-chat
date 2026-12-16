import {copyWithAnimation, downloadFile} from "../utils/utils.js";

import {createMarkdownRenderer} from "./renderer.js";
import {createMarkdownParser} from "@roj234/mdstream";
import {queueMacrotask} from "unconscious/common/queueMacrotask.js";

import "./markdown.css";

export const HTMLTagKinds = {
	basic: [
		"details", "summary",
		"b", "i", "u", "p", "br", "em", "kbd", "q", "strong", "code", "ruby", "rp", "rt", "sup", "sub", "small", "center",
		"h1", "h2", "h3", "h4", "h5", "h6",
		"table", "th", "tr", "td", "thead", "tbody", "pre",
		"ul", "ol", "li",
		"section",  "div", "span", "hr", "mark",
		"img", "a",
	],
	//FIXME 做好frames之后删掉这个。
	style: ["style"],
};

const mdParserOptions = {
	allowedTags: HTMLTagKinds.basic,
	quotedText: true,
	preserveLineBreaks: true,
	allowNestedBacktickFences: true
}

/**
 *
 * @param {string[]} tagTypes
 */
export const setAllowHTMLTags = (tagTypes) => {
	const arr = [];
	if (tagTypes) for (let type of tagTypes) {
		arr.push(...HTMLTagKinds[type]);
	}
	mdParserOptions.allowedTags = arr;
}

const SLICE_PER_FRAME = 10000;

/**
 *
 * @param {HTMLElement} container
 * @param {string} md
 * @param {import("@roj234/mdstream").ParserOptions & AiChat.MarkdownRendererOptions} options
 * @param {Function} [callback]
 */
export const renderMarkdownToElement = (container, md, options = {}, callback) => {
	const renderer = createMarkdownRenderer(container, options);
	const parser = createMarkdownParser(renderer, {
		...mdParserOptions,
		...options
	});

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
		...mdParserOptions,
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
	const opt = {...mdParserOptions, stream: true, ...options};
	return createMarkdownParser(
		createMarkdownRenderer(output, opt),
		opt
	);
};

function frameStream(parser, options) {
	let source = '';
	let pos = 0;
	let ended = false;
	let scheduled = false;

	function update() {
		const prevPos = pos;
		pos = Math.min(pos + SLICE_PER_FRAME, source.length);
		parser.write(source.slice(prevPos, pos));
		scheduled = pos < source.length;
		if (scheduled) requestAnimationFrame(update);
		else if (ended) parser.end();
	}

	return {
		set(text) {
			source = text;
			if (!scheduled) update();
		},
		end() {
			ended = true;
			if (!scheduled) parser.end();
		}
	};
}

/**
 *
 * @return {(function(string, HTMLElement, Object): void)|*}
 */
export const createMarkdownStream = () => {
	let parser;
	let prevDOM;

	return (str, dom, options) => {
		if (prevDOM !== dom) {
			if (parser) {
				parser.end();
				parser = null;
			}
			if (!(prevDOM = dom)) return;

			dom.replaceChildren();// 这个给AntiSlop的重试循环用

			parser = frameStream(createStreamingMarkdownParser(dom, options), options);
		}
		if (!str || !parser) return;

		parser.set(str);
	};
};
