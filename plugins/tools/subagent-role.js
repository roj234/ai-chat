import {debugSymbol} from "unconscious";
import {EditableMessageRoles, MessageRoles,} from "/src/states.js";
import "./subagent.css";
import "../agent/RemoteFS_ProcessExit.css";
import {HighlightBox} from "/src/components/TextDiff.jsx";
import {formatDate} from "unconscious/common/Utils.js";

export const AGENT_MESSAGE_ROLE = 'agent-message';
const statusNames = {done: '完成', error: '失败', reply: '回复', ping: '通知'};
const MERGER = debugSymbol("SyntheticMessage");

EditableMessageRoles.add(AGENT_MESSAGE_ROLE);
MessageRoles[AGENT_MESSAGE_ROLE] = {
	name: "智能体消息",
	role: 'user',
	combine: true,
	compose(item, output) {
		let content = `<agent-message from="${item.from}" name="${item.name}" type="${item.type}">\n\n${item.content}\n\n</agent-message>`;

		const last = output.at(-1);
		if (last[MERGER]) last.content += content;
		else output.push({
			role: 'user',
			content,
			[MERGER]: 1
		});
	},
	renderContent(item, chunks, index, isEditing, messages, defaultRenderContent) {
		if (isEditing(item)) {
			chunks.push({
				type: "text",
				text: item.content,
				key: item,
			})
			return;
		}

		chunks.push({
			type: "html",
			key: item,
			html: () => {
				let pos = item.content.indexOf('\n');
				if (pos < 0) pos = item.content.length;

				return <details className="pe-card">
					<summary className="-header -h">
						<div className="-l ellipsis">
							智能体 <span className="text">#{item.from}</span> <span style={"color:var(--" + (item.type === 'done' ? "ok" : item.type === 'error' ? 'error' : 'text') + ")"}>({statusNames[item.type]})</span>: {item.content.slice(0, Math.min(pos, 120))}
						</div>
						<div className="-r">{formatDate('H:i', item.time)}</div>
					</summary>
					<div className="-body">
						<HighlightBox filename=".md" code={item.content}/>
					</div>
				</details>
			}
		})
	},
	keyFunc(chunk, keys) {
		keys.push(chunk.key.content, chunk.type);
		return keys;
	}
};
