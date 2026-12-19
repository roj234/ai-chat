import {getToolParameters, registerToolset} from "/src/toolset.js";
import {formatSize} from "unconscious/common/Utils.js";
import {renderMarkdownToElement} from "/src/markdown/markdown.js";
import {createReactiveJSON, createReactiveMarkdown} from "/common/ReactiveJSON.js";
import {openMenu, showToast} from "/src/components/Layer.js";
import {unconscious} from "unconscious";
import {EVENT_BUS, MessageRoles, onConversationLoaded, selectedConversation} from "/src/states.js";
import {updateConversation} from "/src/database.js";
import {appendText} from "/src/inject-message.js";
import {customRoleRegHelper} from "./pluginApi.js";

/** @type {AiChat.FunctionTool} */
const SubmitResponse = {
	name: "SubmitResponse",
	description: 'Put your complete response in "content". No text outside.',

	interactive: true,
	script(par, response, conv, toolName, message) {
		if (response.ran) return "Submitted";
		response.ran = true;

		if (conv.acf.convert) {
			const calls = message.tool_calls;
			const idx = calls.findIndex(call => call.result === response);
			if (idx != null && idx >= 0) {
				if (calls.length === 1) {
					delete message.tool_calls;
				} else {
					message.tool_calls.splice(idx, 1);
				}
				appendText(par.content, message);
			}
		}
	},
	title: (req, ctx) => {
		const par = getToolParameters(ctx, req);
		return `正文 (${par ? formatSize(par.content.length) : "..."})`
	},
	renderInput: (ctx, box, tc) => {
		const par = getToolParameters(ctx, tc);
		return par ? "省略，见下文" : false;
	},
	renderOutput: () => "",

	artifact: 'o',
	renderer(ctx, final, tc) {
		const par = getToolParameters(ctx, tc);
		return renderMarkdownToElement(<div className="md" />, par.content);
	},
	streamRenderer(inputBox) {
		const [proxy, update] = createReactiveJSON();
		inputBox.replaceWith(createReactiveMarkdown(<div className="md"/>, proxy.content));
		return update;
	},

	parameters: {
		type: "object",
		properties: {
			content: {
				type: "string",
				description: 'Your complete response.',
			},
		},
		required: ["content"]
	}
};
const name = SubmitResponse.name;

const ID = "ContentFilter";

EVENT_BUS.on('makeRequestBody', (conv, _, body) => {
	if (conv.acf?.enforce) {
		if (body.tool_choice != null) throw ID+": 请求体已存在 tool_choice 字段";
		body.tool_choice = {
			type: "function",
			function: { name }
		}
	}
});

const [registerRole, unregisterRole] = customRoleRegHelper(ID);

onConversationLoaded((conv, path, messages) => {
	if (conv.acf?.transform) registerRole(conv, messages);
});

MessageRoles[ID] = {
	async preprocess(self, messages, conv) {
		let output;
		let seq = 1;

		let k = 0;
		for (let i = 0; i < messages.length; i++, k++) {
			const m = messages[i];
			const content = m.content;
			if (m.role !== 'assistant' || !content) continue;

			if (Array.isArray(content)) {
				showToast(ID+`: 跳过 messages[${i}] 的 Transform: 多模态内容`);
				continue;
			}
			if (m.tool_calls?.some(s => s.function.name === name)) {
				showToast(ID+`: 跳过 messages[${i}] 的 Transform: 已存在 ${name} 工具`);
				continue;
			}

			(output ??= [...messages])[i] = {
				...m,
				content: "",
				tool_calls: [
					...m.tool_calls ?? [],
					{
						id: `_${name}_` + seq++,
						type: 'function',
						function: {
							name: name,
							arguments: JSON.stringify({content})
						},
						result: {success: true, content: `Submitted`}
					}
				]
			};
		}

		return output ?? messages;
	}
}

registerToolset(ID, `反输出审核
听说AG的哈基米不审工具调用
右键或长按打开配置菜单
Adagio: 输出的工具调用转为正文（建议开）
Moderato: 输入中的正文转为工具调用（选开）
Allegro: 阻止模型输出正文（会无法调用其它工具）`, [SubmitResponse], {
	systemPrompt: `Respond by calling ${name} now, with your complete response in "content". NO TEXT OUTSIDE THAT TOOL CALL.`,
	menu: (ev) => {
		const conv = unconscious(selectedConversation);
		const acf = conv?.acf;
		if (!acf) return;

		ev.preventDefault();
		openMenu(ev, ev.target.closest('ul'), [
			{icon: acf.convert ? "ri-checkbox-line" : "ri-volume-mute-line", label: "Adagio", act: () => {
				acf.convert ^= 1;
				updateConversation(conv);
			}},
			{icon: acf.transform ? "ri-checkbox-line" : "ri-music-line", label: "Moderato", act: () => {
				const now = acf.transform ^= 1;
				if (now) registerRole(conv)
				else unregisterRole(conv)
				updateConversation(conv);
			}},
			{icon: acf.enforce ? "ri-checkbox-line" : "ri-music-2-line", label: "Allegro", act: () => {
				acf.enforce ^= 1;
				updateConversation(conv);
			}},
		]);
	},
	onActivated(conv) {
		conv.acf = { convert: 1, transform: 1 };
		registerRole(conv)
		return [SubmitResponse];
	},
	onDeactivated(conv) {
		unregisterRole(conv)
		delete conv.acf;
	}
});