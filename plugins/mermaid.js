import {registerCodeBlockRenderer} from "/src/markdown/markdown.js";
import {PLACEHOLDERS} from "/src/utils/placeholder.js";
import {getRandomString} from "/src/utils/utils.js";
import "./mermaid.css";

PLACEHOLDERS['mdfmt'] += `\n- Mermaid diagrams are supported (\`\`\`mermaid).`;

const moduleURL = import.meta.env.DEV ? new URL('/assets/pele.js', import.meta.url).href : './pele.js';

let mountAsync, mathMeasurer;
const MATH_SCAN = Symbol('mathScan');

registerCodeBlockRenderer("mermaid", (code, language, node, is_finished, options) => {
	mountAsync ??= import(/* @vite-ignore */moduleURL).then(module => module.mountAsync);

	if (!mathMeasurer) {
		const start = node[MATH_SCAN] ?? 0;
		if (code.includes('$$', start)) {
			mathMeasurer = import("../src/markdown/latex.js").then(e => e.mathMeasurer);
		} else {
			node[MATH_SCAN] = Math.max(0, code.length - 1);
		}
	}

	if (!is_finished) return true;

	// for [copy code] button
	node._value = node.textContent = code;

	mountAsync.then(async (mountAsync) => {
		if (node.isConnected) {
			const options = {
				idPrefix: getRandomString(6)+'-',
				//now: Date.now(),
				onRender() {
					node.className = "mermaid";
				}
			};
			// 加载了就直接用
			if (mathMeasurer) options.math = await mathMeasurer;
			mountAsync(node, code, options);
		}
	});
});