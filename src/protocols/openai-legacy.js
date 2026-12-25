import {debugSymbol} from "unconscious";
import {applyDelta} from "/common/fetch-utils.js";
import {LLM_COST_SCALE} from "/backend/sync.js";
import {SP_GENERATE, SP_PREFILL, SP_WAIT} from "../components/StatusPill_state.js";
import {createThinkTagParser} from "./think-tags.js";
import {extractReasoningTextFromDetails} from "./common.js";

export const DS_TITLE = debugSymbol("DeepSeek-Title");

/**
 * 每次生成独立持有解析状态。push 接收完整 SSE 数据；finish 在中断和重试时也要执行。
 * @param {AiChat.AssistantMessage} assistantMessage
 * @param {Partial<AiChat.LocalPreset>} config
 * @param {Partial<AiChat.BillingLog>} log
 * @param {AiChat.LLMResponseWriter} writer
 * @param {object} hooks
 */
export default function OpenAILegacy(assistantMessage, config, log, writer, hooks) {
	const {progressKind, progressValue} = hooks;
	const now = Date.now;
	let firstPacketTime, localTimeDelta = 0;
	let lastActivity, finishReason, resumable, refuseText = '';

	let prefill = assistantMessage.content.at(-1)?.text;
	let thinkPrefill = !prefill && assistantMessage.think?.content;
	let format = assistantMessage.think?.format;

	const reasoning = (text, source) => {
		format = source;

		if (text) {
			if (thinkPrefill && config.canPrefill === 'echo' && text.startsWith(thinkPrefill)) text = text.slice(thinkPrefill.length);
			thinkPrefill = null;
		}

		writer.reasoning(text).format = source;
	};

	const resumeTag = !prefill && format?.startsWith('m') ? format.slice(1) : undefined;
	const tags = resumeTag || (config.parseThinkTag && !prefill)
		? createThinkTagParser({text: writer.text, reasoning, resumeTag})
		: null;

	const onText = text => {
		if (prefill && config.canPrefill === 'echo' && text.startsWith(prefill)) text = text.slice(prefill.length);
		prefill = null;

		if (tags) tags.push(text);
		else writer.text(text);
	};
	const flushText = () => tags?.flush();

	const tools = [];

	function push(json, messageType) {
		const res = json.resumable;
		if (res) resumable = res;

		if (!log.request_id) {
			const acCacheCreation = json.new_cached;
			if (acCacheCreation) {
				hooks.cache(acCacheCreation);
				return;
			}

			progressKind.value = SP_WAIT;

			const {id, model} = json;

			hooks.refresh();

			log.request_id = id;
			log.model = assistantMessage.model ||= model;

			firstPacketTime = now();
			if (resumable) {
				hooks.resume(id, resumable);
				localTimeDelta = resumable.now - firstPacketTime;
				firstPacketTime = resumable.start;
			}

			log.time = firstPacketTime;

			// 必须比上一条消息更晚以保证导出-导入不错位
			const lastMessageTime = hooks.previousTime();
			assistantMessage.time = lastMessageTime ? Math.max(firstPacketTime, lastMessageTime + 1) : firstPacketTime;

			progressValue.start = firstPacketTime;
		}

		const promptProgress = json.prompt_progress;
		if (promptProgress) {
			progressKind.value = SP_PREFILL;
			const progress = promptProgress.processed / promptProgress.total;
			if (progress < 1) {
				progressValue.value = progress;
				return;
			}
			progressKind.value = SP_WAIT;
		}

		const timings = json.timings;
		if (timings) {
			progressValue.value = {
				tps: timings.predicted_per_second,
				tokens: timings.predicted_n
			};
		}

		/** @type {OpenAI.ChatChoice} */
		const chunk = json.choices?.[0];

		if (!finishReason && chunk?.finish_reason) log.finish_reason = finishReason = chunk.finish_reason;
		if (finishReason) {
			log.duration = now() + localTimeDelta - firstPacketTime;
			const currentContext = extractOpenAIUsageMetrics(json, log);
			hooks.usage(currentContext);
		}

		const delta = chunk?.delta;
		if (!delta) return;

		if (delta.refusal) refuseText += delta.refusal;

		const details = delta.reasoning_details;
		if (!delta.content && !delta.reasoning && !delta.reasoning_content && !details && !delta.tool_calls && !delta.images) return;

		lastActivity = now();
		progressKind.value = SP_GENERATE;

		if (hooks.sample(chunk)) throw 'prefill';

		let s = delta.reasoning;
		if (s) reasoning(s, 'r');
		else {
			s = delta.reasoning_content;
			if (s) reasoning(s, 'rc');
		}

		if (details) {
			const rd = assistantMessage.reasoning_details = applyDelta(assistantMessage.reasoning_details, details);
			format = 'rd';
			if (!s) {
				for (const part of details) {
					const type = part.type ?? assistantMessage.reasoning_details[part.index]?.type;
					if (type === 'reasoning.text') reasoning(part.text, format);
					if (type === 'reasoning.summary') reasoning(part.summary+'\n\n', format);
				}
			}
		}

		s = delta.content;
		if (s) onText(delta.content);

		s = delta.images;
		if (s) {
			flushText();
			for (const image of s)
				writer.image(image.image_url.url);
		}

		s = delta.tool_calls;
		if (s) {
			flushText();
			for (const {index, ...item} of s) {
				// 问题：带工具调用的预填充语义不明确
				let tw = tools[index];
				if (!tw) {
					tw = writer.tool(item.id, item.function.name);
					if (index != null) tools[index] = tw;
					else tools.push(tw);
				}

				const arg = item.function?.arguments;
				if (arg) tw.arg(arg);

				/*const tc = tw.o;
				applyDelta(tc, item);
				$update(tc);*/
			}
		}

		log.latency ??= (resumable?.ft ?? lastActivity + localTimeDelta) - firstPacketTime;
	}

	const complete = () => {
		if (finishReason === 'content_filter' || refuseText) assistantMessage.error = {name: 'refusal', message: refuseText};
	};

	const finish = () => {
		const think = assistantMessage.think;
		const rd = assistantMessage.reasoning_details;

		if (format === 'rd' && think && rd && extractReasoningTextFromDetails(rd) === think.content) {
			delete think.content;
		}
	};

	return {push, complete, flush: flushText, finish, get lastActivity() { return lastActivity; }};
}

/**
 *
 * @param {OpenAI.BaseResponse} json
 * @param {AiChat.BillingLog} log
 * @return {number}
 */
export const extractOpenAIUsageMetrics = (json, log) => {
	console.log("usage", json);

	const title = json.choices?.[0]?.delta?.title;
	if (title) log[DS_TITLE] = title;

	let {provider, usage, timings} = json;
	if (!usage) usage = json.choices?.[0].usage;

	if (provider && log.provider.indexOf('/') < 0) log.provider += "/"+provider;

	let tokens;

	if (usage) {
		let {
			prompt_tokens, prompt_tokens_details,
			completion_tokens, completion_tokens_details,
			total_tokens,
			cost
		} = usage;

		const {reasoning_tokens = 0} = completion_tokens_details || {};
		const {cached_tokens = 0, cache_write_tokens = 0} = prompt_tokens_details || {};

		log.input_tokens = prompt_tokens - cached_tokens;
		log.output_tokens = total_tokens ? total_tokens - prompt_tokens : completion_tokens; // maybe better

		if (cached_tokens) log.cached_tokens = cached_tokens;
		if (reasoning_tokens) log.reasoning_tokens = reasoning_tokens;
		if (cache_write_tokens) log.cache_write_tokens = cache_write_tokens;
		if (cost) {
			log.cost = Math.round(cost * LLM_COST_SCALE);
			log.currency = "USD";
		}

		tokens = total_tokens;
	}

	if (timings) {
		let {cache_n, prompt_n, predicted_n, predicted_per_second} = timings;

		log.provider = 'llama.cpp';
		log.input_tokens = prompt_n;
		log.output_tokens = predicted_n;
		log.cached_tokens = cache_n;
		log.tps = predicted_per_second;

		tokens = prompt_n+predicted_n+cache_n;
	}

	return tokens;
};

// Compact messages need no projection. Never put display-only parts on the wire.
export const __legacy_projectContent = content => {
	if (!Array.isArray(content) || !content.some(p => p.type === 'think' || p.type === 'tools')) return content;
	return content.filter(p => p.type !== 'think' && p.type !== 'tools');
};