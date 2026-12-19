import {debugSymbol} from "unconscious";
import {EditableMessageRoles, EVENT_BUS, MessageRoles} from "/src/states.js";
import {HighlightBox} from "/src/components/TextDiff.jsx";
import {JsonEditor} from "/src/components/JsonEditor.jsx";
import {escapeHtmlAttr} from "@roj234/shared/strings";
import "./RemoteFS_ProcessExit.css";

export const PROCESS_EXIT_ROLE = 'process-exit';
const MERGER = debugSymbol("SyntheticMessage");
const prefixOrNone = (s, prefix, def = '') => s ? prefix + s : def;

EditableMessageRoles.add(PROCESS_EXIT_ROLE);
MessageRoles[PROCESS_EXIT_ROLE] = {
	name: "进程退出",
	role: 'user',
	combine: true,
	compose(item, output) {
		const event = item.content;
		let content;

		if (event) {
			const logFile = event.logFile;
			content = `<process pid=${item.pid} exitCode="${event.code}" elapsed="${(event.duration/1000).toFixed(1)}s"${logFile ? ` logFile="${escapeHtmlAttr(logFile)}"` : ""}>${prefixOrNone(event.message, '\n')}${prefixOrNone(event.log, logFile ? '\n\n### Last 50 lines of output\n\n' : '\n\n### Output', '\n\nNo output')}</process>`;
		} else {
			content = `<process pid="${item.pid}">Sandbox restarted, no further notifications for this PID, and it MAYBE died.</process>`;
		}

		const last = output.at(-1);
		if (last[MERGER]) last.content += content;
		else output.push({
			role: 'user',
			content,
			[MERGER]: 1
		});
	},
	renderContent(item, chunks, index, isEditing) {
		const event = item.content;
		chunks.push({
			type: "html",
			key: item,
			edit: isEditing(item),
			html: () => {
				if (isEditing(item)) {
					return <JsonEditor value={event} onChange={(str, obj, error) => {
						if (!error) item.content = obj;
					}} />;
				}

				if (!event) {
					return <details className="pe-card">
						<summary className="-header -nc">
							<div className="-l ellipsis">
								进程 <span className="text">#{item.pid}</span> <span title="文件服务重启">大概<sup>*</sup></span>已终止
							</div>
						</summary>
					</details>;
				}

				const hasLog = !!event.log;
				return <details className="pe-card">
					<summary className={"-header -h" + (hasLog ? "" : " -nc")}>
						<div className="-l ellipsis">
							进程 <span className="text">#{item.pid}</span> {event.message || "已退出"} <span style={"color:var(--"+(event.code === '0x0' ? "ok" : "error")+")"}>({event.code.slice(2)})</span>
						</div>
						<div className="-r">{(event.duration/1000).toFixed(2)}s</div>
					</summary>

					{hasLog && <div className="-body">
						<div className="-logs-header">
							<span>{event.logFile ? '最后 50 行输出' : '输出'}</span>
							{event.logFile && <button className="ri-file-3-line ghost" onClick={() => {
								EVENT_BUS.post(['viewFile'], event.logFile);
							}}>打开日志
							</button>}
						</div>
						<HighlightBox filename=".log" code={event.log}/>
					</div>}
				</details>
			}
		})
	},
	keyFunc(chunk, keys) {
		keys.push(chunk.key.content, chunk.edit);
		return keys;
	}
};
