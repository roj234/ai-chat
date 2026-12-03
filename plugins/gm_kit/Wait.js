import {$cleanup, debugSymbol, unconscious} from "unconscious";
import {submitUserChatMessage} from "/src/api-request.js";
import {getToolParameters} from "/src/toolset.js";
import {EVENT_BUS, LOCKED, selectedConversation} from "/src/states.js";
import {getImmediateMessages, markMessageDirty} from "/src/database.js";
import {lockConversation, unlockConversation} from "/src/conversation-lock.js";

const TIMEOUT = debugSymbol("TimeoutId");

const finish = async (response, message, conv) => {
	// getImmediateMessages 是检测这条对话是不是已经被删除了
	if (null == response.success && !conv[LOCKED] && getImmediateMessages(conv)?.at(-1) === message) {
		if (response[TIMEOUT]) {
			response.content = `timeout: ${response.duration = Date.now() - response.time}ms elapsed`;
			response.success = true;
		}
		markMessageDirty(message);
		submitUserChatMessage(true, conv);
	}
};

/**
 * @type {AiChat.FunctionTool<{
 *     deadline: number,
 * }>}
 */
export const Wait = {
	name: "Wait",
	description:
		"Wait for user message or asynchronous notifications. "
		+ "Returns early with `interrupt` if a message is injected; otherwise returns `timeout`."
		+ "\n"
		+ "Use for timed interactions (QTE), reminders, or waiting real-time events. "
		+ "\n"
		+ "Note for QTE: account reading / typing latency. The user needs time to read the prompt, think, type, and send. "
		+ "10 seconds is only appropriate for single-key / single-click prompts. ",
	interactive: true,
	parameters: {
		type: "object",
		properties: {
			label: {
				type: "string",
				description: "Short human-readable timer name.",
				maxLength: 60
			},
			duration: {
				type: "integer",
				description: "Relative wait in seconds.",
				minimum: 5,
				maximum: 300
			},
			until: {
				type: "string",
				description: "Absolute ISO-8601 timestamp with timezone. Mutually exclusive with `duration`.",
				example: "2026-06-01T08:00:00+08:00"
			}
		}
	},
	title(req, ctx) {
		const par = getToolParameters(ctx, req);
		let str = par.duration != null ? '等待 '+par.duration+"s" : "等到 "+new Date(par.until).toLocaleString();
		return par.label ? str+`: `+par.label : str;
	},

	script({ duration, until, label }, response, conv, toolName, message)  {
		// 异步消息
		const now = Date.now();
		if (response.deadline != null || conv.pendingMessages) {
			let reason = '';

			if (!(TIMEOUT in response)) {
				if (now > response.deadline)
					reason = " (Note: harness restarted in the duration)";
			} else {
				if (response[LOCKED]) {
					unlockConversation(conv.id);
					delete response[LOCKED];
				}
				clearTimeout(response[TIMEOUT]);
			}

			return `interrupt${reason}: ${now - response.time}ms elapsed`;
		}

		let ddl;
		if (duration != null) {
			if (until) throw 'Both duration and until are specified';
			ddl = now + duration * 1000;
		} else {
			if (!until) throw 'Neither duration or until is specified';
			ddl = Date.parse(until);
			if (isNaN(ddl)) throw 'Invalid Date';
			const t = ddl - now;
			if (t < 0) return `Timeout already (${t}ms passed)`;
		}

		response.time = now;
		response.deadline = ddl;

		if (conv.meta?.owner) {
			return new Promise((resolve) => {
				const cancel = EVENT_BUS.onoff('messageInject', conv_ => {
					if (conv_ === conv) {
						resolve(`interrupt: ${now - response.time}ms elapsed`);
						clearTimeout(t);
						cancel();
					}
				});

				const t = setTimeout(() => {
					cancel();
					resolve(`timeout: ${now - response.time}ms elapsed`);
				}, ddl - response.time);
			});
		}

		lockConversation(conv.id);
		response[LOCKED] = true;
		response[TIMEOUT] = setTimeout(() => finish(response, message, conv), ddl - response.time);
	},
	keyFunc(keys, response, frozen, message) {
		keys.push(frozen);
		// 手动输入
		if (frozen && null == response.content && response.deadline != null) {
			response.success = true;
			response.content = `interrupt: ${response.duration = Date.now() - response.time}ms elapsed`;
			clearTimeout(response[TIMEOUT]);
			markMessageDirty(message);
		}
	},
	renderer(response, has_successor, call, message) {
		if (has_successor || response.deadline == null) return;

		const now = Date.now();
		const start = response.time;
		const deadline = response.deadline;
		const duration = deadline - start;
		const elapsed = now - start;

		const conv = unconscious(selectedConversation);
		const onFinish = () => finish(response, message, conv);

		const timing = `animation-duration:${duration}ms;animation-delay:-${Math.min(elapsed, duration)}ms`;

		const el = (<div className="rp-timer"><div className="pbar" style={timing} /></div>);

		const left = deadline - now;
		if (left > 0 && !conv.pendingMessages) {
			if (null == response[TIMEOUT]) {
				const timer = setTimeout(onFinish, left);
				$cleanup(el, () => {clearTimeout(timer);});
			}
		} else {
			onFinish();
		}

		return el;
	}
}

