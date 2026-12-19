import {queueMacrotask} from "unconscious/common/queueMacrotask.js";
import {createDOMParser, toMathML} from "@roj234/deltatex";
import "@roj234/deltatex/styles.css";

export {toMathML, createDOMParser};

const probe = document.createElement('div');
probe.style.cssText = 'position:absolute;left:-9999px;visibility:hidden;display:inline-block;white-space:nowrap';

export const mathMeasurer = (tex, size) => {
	if (!probe.isConnected) document.body.append(probe);

	try {
		probe.innerHTML = toMathML(tex, { display: true });
	} catch {
		return null;
	}

	probe.style.fontSize = `${size}px`;
	const expression = probe.querySelector('math');
	const { width, height } = expression.getBoundingClientRect();
	return { html: expression.outerHTML, width, height };
};

// 以后如果类似的东西多了可以考虑放到util里面
/**
 * @param {string}   selector
 * @param {boolean}  [partial]
 * @return {HTMLElement[]}
 */
function getSelectedNodes(selector, partial = true) {
	const sel = getSelection();
	if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return [];

	const result = [];
	const seen = new Set();

	const push = (node) => {
		if (seen.has(node)) return;
		if (node.nodeType === Node.ELEMENT_NODE && !node.matches(selector)) return;
		seen.add(node);
		result.push(node);
	};

	for (let i = 0; i < sel.rangeCount; i++) {
		const range = sel.getRangeAt(i);

		let root = range.commonAncestorContainer;
		if (root.nodeType === Node.TEXT_NODE) continue;

		const walker = document.createTreeWalker(
			root,
			NodeFilter.SHOW_ELEMENT,
			{
				acceptNode(node) {
					if (!sel.containsNode(node, true)) return NodeFilter.FILTER_REJECT;

					if (node.nodeType === Node.ELEMENT_NODE) {
						// 元素自身不匹配 selector，但后代可能匹配 → SKIP 继续下钻
						if (!node.matches(selector)) return NodeFilter.FILTER_SKIP;
					}

					// 要求“完全选中”：部分选中的节点只 SKIP 自己，仍要下钻
					// （父元素未被完全选中时，子元素仍可能被完全选中）
					if (!partial && !sel.containsNode(node, false)) return NodeFilter.FILTER_SKIP;

					return NodeFilter.FILTER_ACCEPT;
				},
			}
		);

		let node = walker.nextNode();
		while (node) {
			push(node);
			node = walker.nextNode();
		}
	}

	return result;
}

addEventListener('copy', (e) => {
	if (!e.clipboardData) return;

	const nodes = getSelectedNodes('[data-latex]');
	if (!nodes.length) return;

	const backup = nodes.map(item => {
		const text = new Text(item.dataset.latex);
		item.replaceWith(text);
		return text;
	});

	queueMacrotask(() => {
		nodes.forEach((node, i) => {
			backup[i].replaceWith(node);
		})
	})
});