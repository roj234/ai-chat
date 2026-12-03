import {registerCodeBlockRenderer} from "/src/markdown/renderer.js";
import {prettyError} from "/src/utils/utils.js";
import {callFileSystemFunc, createFileSystem} from "/plugins/agent/index.js";
import {AS_IS, debugSymbol} from "@roj234/shared";
import {TemplateFormatter} from "/common/template-formatter.js";
import {createStreamingMarkdownParser, HTMLTagKinds, renderMarkdownToElement} from "/src/markdown/markdown.js";
import {EVENT_BUS} from "/src/states.js";

const STATE = debugSymbol("Widget");
const CACHE = debugSymbol("WidgetCache");

EVENT_BUS.on('convCacheClear', conv => {delete conv[CACHE];});

const allowedTags = new Set([...HTMLTagKinds.basic, ...HTMLTagKinds.style]);

registerCodeBlockRenderer("widget", (text, language, node, is_finished, context) => {
	const conv = context.conversation;
	if (!conv?.activatedModules?.has("MultimediaGeneration")) {
		if (!is_finished) return true;
		return node.textContent = text;
	}

	const pre = node.closest('pre');
	const base = 'widgets/';

	let p = pre[STATE] ??= ((async ()=> {
		const fs = await createFileSystem(conv.mnt.rpm);
		const widgetId = pre.dataset.id;
		const tf = (conv[CACHE]??={})[widgetId] ??= TemplateFormatter.compile(await (await callFileSystemFunc(fs, 'readRaw', {path: base+widgetId+".html"})).text());

		const template = tf.format(pre.dataset);
		const host = <div/>;
		const root = host.attachShadow({mode: "open"});
		renderMarkdownToElement(root, template, {
			noHighlight: true, allowedTags,
			fs, base,
		});

		const query = '[data-widget-content]';
		const dom = root.querySelector(query);
		if (dom == null) throw '找不到 '+query;
		const widgetContent = dom.dataset.widgetContent;

		if (widgetContent === 'raw') {
			pre[STATE] = (text) => dom.textContent = text;
		} else if (widgetContent === 'md') {
			let index = 0;
			const parser = createStreamingMarkdownParser(dom, {
				noHighlight: true, allowedTags,
				...context,
			});
			pre[STATE] = (text, is_finished) => {
				parser.write(text.slice(index));
				index = text.length;
				if (is_finished) parser.end();
			}
		} else {
			throw '未知 widget 内容类型 '+widgetContent;
		}

		pre.replaceWith(host);
	})()).catch((e) => {
		pre.replaceChildren(<div className="error">{prettyError(e)}</div>);
		pre[STATE] = false;
		return AS_IS;
	});

	if (p) {
		if (typeof p === 'function') p(text, is_finished);
		else p.then(() => pre[STATE](text, is_finished));
	}
});
