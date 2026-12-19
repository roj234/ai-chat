import {unconscious} from "unconscious";
import {openMenu} from "/src/components/Layer.js";
import {updateConversation} from "/src/database.js";
import {AskUser} from "./AskUser.js";
import {RollDice} from "./RollDice.js";
import {UpdateVariable} from "./Variables.js";
import {Wait} from "./Wait.js";
import {registerToolset} from "/src/toolset.js";
import {createFileSystem} from "../agent/index.js";
import {customRoleRegHelper} from "../pluginApi.js";
import {MessageRoles, onConversationLoaded, selectedConversation} from "/src/states.js";
import {inspect} from "@roj234/util-inspect";
import {debugSymbol} from "@roj234/shared";

import "./ui/inline-image.js";
import "./ui/inline-widget.js";
import "./ui/gm-tts.js";
import "./ui/gm-fx.js";
import "./ui/gm-audio.js";
import "./ui/gm-director.ts";

// 这个之后会真正的合并然后删除，现在依然是保留实验性用途
import "./schema/StoryTurn.js";
import {GLOBAL_SETTINGS} from "../../src/settings.js";

const ID = "GMToolkit";

const [registerRole, unregisterRole] = customRoleRegHelper(ID);
const toolDefs = [AskUser, RollDice, UpdateVariable, Wait];

registerToolset(
	ID,
	"Interactive scenarios / tabletop roleplay: dice rolls, timers, and visual overlays. Use when the task requires user choices, random outcomes, structured state tracking, countdowns, or roleplay-style simulation.",
	toolDefs,
	{
		usable: true,
		menu: (ev) => {
			const conv = unconscious(selectedConversation);
			const gm = conv?.gm;
			if (!gm) return;

			ev.preventDefault();
			openMenu(ev, ev.target.closest('ul'), [
				{icon: gm.immediateInject ? "ri-checkbox-line" : "ri-checkbox-blank-line", label: "立即注入", act: () => {
					gm.immediateInject ^= 1;
					updateConversation(conv);
				}},
			]);
		},
		onActivated(conv) {
			registerRole(conv);
			conv.gm = {};
			return toolDefs;
		},
		onDeactivated(conv) {
			unregisterRole(conv);
			delete conv.gm;
		}
	}
);

onConversationLoaded((conv, path, messages) => {
	if (conv.activatedModules?.has(ID)) registerRole(conv, messages);
});

registerToolset("MultimediaGeneration", "启用内联生成和导演标记\n[管理](aint-fs://rp_media) [说明](<aint-send://根据上述资料，请教我如何使用角色扮演功能 $rp-guide >)", [], {
	async onActivated(conv) {
		const rpm = (conv.mnt??={}).rpm ??= {
			fs_builtin: true,
			fs_base: "rp_media",
			fs_name: "角色扮演数据和内容缓存",
		};
		await createFileSystem(rpm);
		return [];
	},
	onDeactivated(conv) {
		delete conv.mnt.rpm;
	}
});

const variableCache = debugSymbol("VariableState");

MessageRoles[ID] = {
	async preprocess(self, messages, conv) {
		const variables = inspect(conv.variables, (k, v) => k.charCodeAt(0) === 95/*_*/ ? undefined : v);
		if (!variables || variables === "{}") return messages;

		const last = messages.at(-1);
		if (!last) return messages;

		let lastUserIndex, text;

		if (conv.gm.immediateInject) {
			lastUserIndex = messages.findLastIndex(s => s.role === 'user');
			if (lastUserIndex < 0) return messages;

			// 立即注入：跟随最后一条 user 消息
			if (last.role === 'user') conv[variableCache] = null;
			text = conv[variableCache] ??= `<variables>${variables}</variables>`;
		} else {
			let lastChangeIndex;

			// 延迟注入：任意 UpdateVariable 之后的第一条 user 消息前
			for (let i = messages.length - 1; i >= 0; i--) {
				const m = messages[i];
				if (m.role === 'user') {
					lastUserIndex = i;
				} else if (m.tool_calls?.find(f => f.function.name === UpdateVariable.name)) {
					lastChangeIndex ??= i;
					if (lastUserIndex != null) break;
				}
			}
			if (null == lastUserIndex) return messages;

			// invalidate在调用 UpdateVariable 之后，并且用户发送了新的user消息
			if (conv[variableCache]?.[1] !== messages[lastUserIndex]) conv[variableCache] = null;
			const state = conv[variableCache] ??= [`<variables>${variables}</variables>`, messages[lastUserIndex]];
			text = state[0];
		}

		const copy = [...messages];

		let content = messages[lastUserIndex].content;
		if (Array.isArray(content)) content = [{ type: "text", text: text+'\n\n' }, ...content];
		else content = text+'\n\n'+content;

		copy[lastUserIndex] = {
			role: 'user',
			content
		}

		return copy;
	}
}

GLOBAL_SETTINGS.push({
	id: "renderCPS",
	_tab: "tools",
	name: "（实验性）导演播放速度（字/秒）",
	title: "仅用于开启多媒体生成的会话正文。",
	type: "number",
	min: 1,
	max: 300,
	step: 1,
	default: 24,
	inline: true
},);