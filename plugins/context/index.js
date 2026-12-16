import "./subjective-compaction.js";
import {COMMAND_REGISTRY} from "/src/commands.js";
import {unconscious} from "unconscious";
import {selectedConversation} from "/src/states.js";

COMMAND_REGISTRY["ctx"] = [
	() => import ("./MessageFold.jsx").then(mod => mod.showMessageFolder()),
	"打开上下文管理器"
]

COMMAND_REGISTRY["compact"] = [
	() => {
		const conv = unconscious(selectedConversation);
		if (conv) {
			return import ("./passive-compaction.js").then(mod => mod.manualCompaction(conv));
		}
	},
	"总结当前对话（注：适用于干活）"
]