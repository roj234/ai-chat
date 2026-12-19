import {$state, $update, unconscious} from "unconscious";
import {STREAM_SIGNAL} from "../states.js";
import {base64DecodeToUint8Array} from "@roj234/shared/base64";
import {AS_IS} from "@roj234/shared";

/**
 * @param {OpenAI.ReasoningDetail[]} details
 * @returns {string}
 */
export const extractReasoningTextFromDetails = details => {
	let str = "";

	for (const item of details) {
		if (item.type === "reasoning.text") {
			str += item.text;
		} else if (item.type === "reasoning.summary") {
			str += item.summary + "\n\n";
		}
	}

	return str.trim();
};

// Compact messages need no projection. Never put display-only parts on the wire.
export const __legacy_projectContent = content => {
	if (!Array.isArray(content) || !content.some(p => p.type === 'think' || p.type === 'tools')) return content;
	const parts = content.filter(p => p.type !== 'think' && p.type !== 'tools');
	return parts.every(p => p.type === 'text') ? parts.map(p => p.text).join('') : parts;
};

export const convertToParts = message => {
	/** @type {(OpenAI.ContentPart | AiChat.OutputPart)[]} */
	let parts = message.content;
	if (!Array.isArray(parts)) {
		parts = message.content = parts ? [{
			type: 'text',
			text: parts
		}] : []
	}
	return parts;
};

export const convertFromParts = (parts, message) => {
	if (parts.length === 1 && parts[0].type === 'text') message.content = parts[0].text;
	if (!parts.length) message.content = '';
};

/**
 * @param {AiChat.AssistantMessage} message
 * @param {{ refresh: Function, progess: Object }} options
 * @return {AiChat.LLMResponseWriter}
 */
export const createResponseWriter = (message, {refresh: syncChunks = AS_IS, progress, clock: _legacy_clock}) => {
	let parts = convertToParts(message);

	const initToolCount = message.tool_calls?.length || 0;
	let seenToolCount = initToolCount;
	const count = s => progress.tps == null && (progress.len = (progress.len ?? 0) + s.length);
	const now = () => Date.now() + (_legacy_clock.delta ?? 0);

	let extended = parts.some(p => p.type === 'think' || p.type === 'tools');
	let stage = !extended && initToolCount ? 'tools' : parts.length ? parts.at(-1).type : message.think?.content ? 'think' : undefined;

	let active, stream, thinking;

	function endThinking() {
		if (thinking) {
			active.duration += now() - active.start;
			delete active.start;
			thinking = false;
			$update(stream);
		}

		delete _legacy_clock.delta;
		delete _legacy_clock.duration;
	}

	const closeChunk = () => {
		if (!active) return;

		endThinking();

		stream.value = 0;
		delete active[STREAM_SIGNAL];
		active = stream = null;
	};

	const write = (kind, delta) => {
		count(delta);

		if (!active || stage !== kind) {
			closeChunk();

			const prefill = stage === kind;
			if (!prefill) {
				const need = stage === 'tools' || stage === 'image_url' || (kind === 'think' && stage);
				const length = message.tool_calls?.length;
				if (need) {
					extended = true;
					if (length > seenToolCount) {
						parts.push({ type: 'tools', count: length - seenToolCount });
						seenToolCount = length;
					}
				}
			}

			if (kind === 'think') {
				thinking = true;
				active = prefill ? (extended ? parts.at(-1) : message).think : { duration: _legacy_clock.duration ?? 0 };
				active.content ??= '';
				active.start = now();

				if (extended) {
					if (prefill) parts.at(-1).think = active;
					else parts.push({type: 'think', think: active});
				}
				else message.think = active;
			} else {
				if (!prefill) parts.push({type: 'text', text: ''});
				active = parts.at(-1);
			}

			stream = active[STREAM_SIGNAL] ??= $state(0);
			stream.value++; // revision

			syncChunks();

			stage = kind;
		} else {
			$update(stream);
		}

		if (thinking) active.content += delta;
		else active.text += delta;
	};

	return {
		reasoning: delta => {
			write('think', delta);
			return active;
		},
		text: delta => write('text', delta),
		image(url) {
			if (typeof url === 'string') {
				const idx = url.indexOf(',');
				if (idx > 0) {
					const type = url.slice(5, url.indexOf(';'));
					url = new Blob([base64DecodeToUint8Array(url.slice(idx + 1))], {type});
				}
			}

			closeChunk();
			parts.push({type: stage = 'image_url', image_url: {url}});
			syncChunks();
		},
		tool(id, name) {
			closeChunk();
			stage = 'tools';

			const fn = {name, arguments: ''};
			const call = $state({id, type: 'function', function: fn});
			(message.tool_calls ??= []).push(call);
			syncChunks();

			return {
				o: call,
				arg: delta => {
					fn.arguments += delta;
					count(delta);
					$update(call);
				},
				args: obj => {
					const s = fn.arguments = JSON.stringify(obj);
					count(s);
					$update(call);
				}
			};
		},

		end(realEnd) {
			if (realEnd) {
				closeChunk();
				convertFromParts(parts, message);
			} else {
				endThinking();
			}

			const tools = message.tool_calls;
			if (tools)
				for (let i = initToolCount; i < tools.length; i++)
					tools[i] = unconscious(tools[i]);
		}
	};
};