import {COMMAND_REGISTRY} from "/src/commands.js";
import {selectedConversation} from "/src/states.js";
import {unconscious} from "unconscious";

COMMAND_REGISTRY['stat'] = [
	() => {
		const conv = unconscious(selectedConversation);
		import("./Statistic.js").then(s => s.openStatistic(conv));
	},
	"显示耗时详情"
]
