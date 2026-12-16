import {applyDelta, sseFetch} from '/common/fetch-utils.js';
import {getProxyAgent} from "../utils/fetch-hook.js";
import {createJsonStream} from "/common/StreamJsonSerializer.js";
import {ProxyResumeManager} from "./api-proxy-resume.js";
import {apiProxyLog as log} from "./api-proxy-utils.js";
import {HttpError} from "../app.js";

/**
 * Create an error tagged with the HTTP status the route handler should answer with.
 * @param {string} message
 * @param {number} [status=400]
 */
const bad = (message, status = 400) => new HttpError(status, message);

// ============================================================================
// region Request translation (Chat Completions -> Anthropic Messages)
// ============================================================================

const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 8192;

const STOP_REASON_MAP = {
	end_turn: 'stop',
	stop_sequence: 'stop',
	max_tokens: 'length',
	tool_use: 'tool_calls',
	refusal: 'content_filter',
	pause_turn: 'stop',
};

const EFFORT_BUDGET_MAP = {
	minimal: 1024,
	low: 2048,
	medium: 8192,
	high: 16384,
	max: 32768,
	xhigh: 32768,
};

const DATA_URL_RE = /^data:([^;,]+)(?:;base64)?,([\s\S]*)$/;

/**
 * Convert an image/document URL or Blob into an Anthropic content block.
 * @param {string | Blob} url
 * @returns {object}
 */
function convertMediaUrl(url) {
	if (url instanceof Blob) {
		const mediaType = url.type || 'image/png';
		return {
			type: mediaType === 'application/pdf' ? 'document' : 'image',
			source: {type: 'base64', media_type: mediaType, data: url},
		};
	}

	if (typeof url !== 'string' || !url) throw bad('Missing image url');

	const m = DATA_URL_RE.exec(url);
	if (m) {
		const mediaType = m[1];
		return {
			type: mediaType === 'application/pdf' ? 'document' : 'image',
			source: {type: 'base64', media_type: mediaType, data: m[2].replace(/\s/g, '')},
		};
	}

	if (url.startsWith('http://') || url.startsWith('https://')) {
		return {
			type: 'image',
			source: {type: 'url', url},
		};
	}

	throw bad('Unsupported image url (only data: and http(s): URLs are accepted)');
}

/**
 * Parse OpenAI tool call arguments JSON string into an object for Anthropic `tool_use.input`.
 * @param {string | undefined} raw
 * @returns {object}
 */
function parseToolInput(raw) {
	if (raw == null || raw === '') return {};
	let parsed;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw bad('Invalid tool call arguments JSON');
	}
	return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {value: parsed};
}

/**
 * Append OpenAI message content (string or content parts array) as Anthropic blocks.
 * @param {string | Array<object>} content
 * @param {Array<object>} blocks
 * @param {string} role
 */
function convertParts(content, blocks, role) {
	if (typeof content === 'string') {
		if (content) blocks.push({type: 'text', text: content});
		return;
	}
	if (!Array.isArray(content)) throw bad(`Unsupported ${role} content`);

	for (const part of content) {
		switch (part.type) {
			case 'text':
				if (part.text) blocks.push({type: 'text', text: part.text});
				break;
			case 'image_url':
				blocks.push(convertMediaUrl(part.image_url?.url));
				break;
			default:
				throw bad(`Unsupported ${role} content part: ${part.type}`);
		}
	}
}

/**
 * Convert an OpenAI system/developer message into Anthropic system text blocks.
 * @param {OpenAI.Message} m
 * @param {Array<object>} systemBlocks
 */
function appendSystemBlocks(m, systemBlocks) {
	const content = m.content;
	if (typeof content === 'string') {
		if (content) systemBlocks.push({type: 'text', text: content});
		return;
	}
	if (!Array.isArray(content)) throw bad(`Unsupported ${m.role} content`);
	for (const part of content) {
		if (part.type !== 'text') throw bad(`Unsupported ${m.role} content part: ${part.type}`);
		if (part.text) systemBlocks.push({type: 'text', text: part.text});
	}
}

/**
 * Convert a single non-system OpenAI message into an Anthropic message `{ role, content: Block[] }`.
 * @param {OpenAI.Message} m
 * @returns {{role: 'user' | 'assistant', content: Array<object>}}
 */
function convertMessage(m) {
	const role = m.role;
	const content = m.content;

	if (role === 'tool') {
		if (!m.tool_call_id) throw bad('Missing tool_call_id in tool message');
		let toolContent;
		if (typeof content === 'string') {
			toolContent = content;
		} else if (Array.isArray(content)) {
			toolContent = [];
			convertParts(content, toolContent, role);
		} else {
			toolContent = '';
		}
		return {
			role: 'user',
			content: [{
				type: 'tool_result',
				tool_use_id: m.tool_call_id,
				content: toolContent,
			}],
		};
	}

	const blocks = [];
	const isAssistant = role === 'assistant';

	if (isAssistant && m.reasoning_details) {
		for (const detail of m.reasoning_details) {
			if (detail.format !== 'anthropic-claude-v1') continue;
			if (detail.type === 'reasoning.text' && detail.signature) {
				blocks.push({
					type: 'thinking',
					thinking: detail.text ?? '',
					signature: detail.signature,
				});
			} else if (detail.type === 'reasoning.encrypted' && detail.data) {
				blocks.push({
					type: 'redacted_thinking',
					data: detail.data,
				});
			}
		}
	}

	if (content != null) {
		convertParts(content, blocks, role);
	}

	if (isAssistant && m.tool_calls) {
		for (const call of m.tool_calls) {
			if (!call.function?.name) throw bad('Invalid tool_call in assistant message');
			blocks.push({
				type: 'tool_use',
				id: call.id,
				name: call.function.name,
				input: parseToolInput(call.function.arguments),
			});
		}
	}

	if (!blocks.length) throw bad('Empty message');
	return {
		role: isAssistant ? 'assistant' : 'user',
		content: blocks,
	};
}

/**
 * Convert an OpenAI Chat Completions request body into an Anthropic Messages request body.
 * @param {OpenAI.ChatCompletionRequest} body validated inbound body.
 * @returns {Object}
 */
export function convertAnthropicRequest(body) {
	if ('n' in body && body.n !== 1) throw bad('n > 1 is not supported');

	const systemBlocks = [];
	const outMessages = [];

	for (const m of body.messages) {
		if (m.role === 'system' || m.role === 'developer') {
			appendSystemBlocks(m, systemBlocks);
			continue;
		}

		const converted = convertMessage(m);
		const prev = outMessages.at(-1);
		if (prev && prev.role === converted.role) {
			prev.content.push(...converted.content);
		} else {
			outMessages.push(converted);
		}
	}

	if (!outMessages.length) throw bad('No user/assistant messages provided');

	const explicitMaxTokens = body.max_completion_tokens ?? body.max_tokens;
	const out = {
		model: body.model,
		max_tokens: explicitMaxTokens ?? DEFAULT_MAX_TOKENS,
		messages: outMessages,
	};

	if (body.stream != null) out.stream = body.stream;
	if (systemBlocks.length) out.system = systemBlocks;

	if (body.temperature !== undefined) out.temperature = body.temperature;
	if (body.top_p !== undefined) out.top_p = body.top_p;
	if (body.top_k !== undefined) out.top_k = body.top_k;
	if (body.stop != null) {
		out.stop_sequences = Array.isArray(body.stop) ? body.stop : [body.stop];
	}
	if (body.user) out.metadata = {user_id: body.user};

	const reasoningMaxTokens = body.thinking_budget_tokens ?? body.reasoning?.max_tokens;
	const reasoningEffort = body.reasoning_effort ?? body.reasoning?.effort;
	if (reasoningMaxTokens != null) {
		out.thinking = reasoningMaxTokens > 0
			? {type: 'enabled', budget_tokens: reasoningMaxTokens}
			: {type: 'disabled'};
	} else if (reasoningEffort != null) {
		if (reasoningEffort === 'none' || reasoningEffort === 'disabled') {
			out.thinking = {type: 'disabled'};
		} else {
			const budget = EFFORT_BUDGET_MAP[reasoningEffort];
			if (budget) out.thinking = {type: 'enabled', budget_tokens: budget};
		}
	}

	if (out.thinking?.type === 'enabled') {
		if (explicitMaxTokens == null && out.max_tokens <= out.thinking.budget_tokens) {
			out.max_tokens = out.thinking.budget_tokens + DEFAULT_MAX_TOKENS;
		}
		// Anthropic rejects non-1 temperature and top_k when extended thinking is enabled.
		if (out.temperature !== undefined && out.temperature !== 1) delete out.temperature;
		delete out.top_k;
	}

	if (body.tools?.length) {
		out.tools = body.tools.map((tool) => {
			if (!tool.function?.name) throw bad('Only function tools supported');
			const fn = tool.function;
			return {
				name: fn.name,
				description: fn.description,
				input_schema: fn.parameters ?? {type: 'object', properties: {}},
			};
		});
	}

	const toolChoice = body.tool_choice;
	let tc;
	if (toolChoice != null) {
		switch (toolChoice) {
			case 'auto': tc = {type: 'auto'}; break;
			case 'required': tc = {type: 'any'}; break;
			case 'none': tc = {type: 'none'}; break;
			default:
				if (typeof toolChoice === 'object' && toolChoice.type === 'function' && toolChoice.function?.name) {
					tc = {type: 'tool', name: toolChoice.function.name};
				} else {
					throw bad('Invalid tool_choice');
				}
		}
		out.tool_choice = tc;
	}

	if (body.parallel_tool_calls === false && tc?.type !== 'none') {
		(out.tool_choice ??= { type: 'auto' }).disable_parallel_tool_use = true;
	}

	const format = body.response_format;
	if (format) {
		if (format.type === 'json_schema') {
			out.output_config = {
				format: {
					type: 'json_schema',
					schema: format.json_schema.schema,
				},
			};
		} else if (format.type !== 'text') {
			throw bad('Unsupported response_format');
		}
	}

	return out;
}

// ============================================================================
// endregion
// ============================================================================

// ============================================================================
// region Response translation (Anthropic Messages -> Chat Completions)
// ============================================================================

/**
 * Convert Anthropic usage counters into OpenAI / OpenRouter usage format.
 * @param {object} usage
 * @returns {OpenAI.OpenRouter.ResponseUsage | undefined}
 */
function convertUsage(usage) {
	if (!usage) return undefined;
	const cacheRead = usage.cache_read_input_tokens ?? 0;
	const cacheWrite = usage.cache_creation_input_tokens ?? 0;
	const prompt = (usage.input_tokens ?? 0) + cacheRead + cacheWrite;
	const completion = usage.output_tokens ?? 0;

	return {
		prompt_tokens: prompt,
		completion_tokens: completion,
		total_tokens: prompt + completion,
		prompt_tokens_details: {
			cached_tokens: cacheRead,
			...(cacheWrite ? {cache_write_tokens: cacheWrite} : {}),
		},
	};
}

/**
 * Convert a non-streaming Anthropic Message object into an OpenAI ChatCompletionResponse.
 * @param {object} resp
 * @returns {OpenAI.ChatCompletionResponse}
 */
export function convertAnthropicResponse(resp) {
	const message = {role: 'assistant', content: null};
	const textParts = [];
	const reasoningDetails = [];
	const toolCalls = [];

	for (const block of resp.content ?? []) {
		switch (block.type) {
			case 'text':
				textParts.push(block.text ?? '');
			break;
			case 'thinking':
				reasoningDetails.push({
					type: 'reasoning.text',
					format: 'anthropic-claude-v1',
					text: block.thinking ?? '',
					...(block.signature ? {signature: block.signature} : {}),
				});
			break;
			case 'redacted_thinking':
				reasoningDetails.push({
					type: 'reasoning.encrypted',
					format: 'anthropic-claude-v1',
					data: block.data,
				});
			break;
			case 'tool_use':
				toolCalls.push({
					id: block.id,
					type: 'function',
					function: {
						name: block.name,
						arguments: JSON.stringify(block.input ?? {}),
					},
				});
			break;
		}
	}

	if (textParts.length) message.content = textParts.join('');
	if (reasoningDetails.length) message.reasoning_details = reasoningDetails;
	if (toolCalls.length) message.tool_calls = toolCalls;

	const nativeReason = resp.stop_reason ?? null;
	const finishReason = nativeReason ? (STOP_REASON_MAP[nativeReason] ?? 'stop') : 'stop';

	return {
		id: resp.id ?? 'chatcmpl-' + Date.now(),
		object: 'chat.completion',
		created: Math.floor(Date.now() / 1000),
		model: resp.model,
		choices: [{
			index: 0,
			message,
			finish_reason: finishReason,
			native_finish_reason: nativeReason,
		}],
		usage: convertUsage(resp.usage),
	};
}

/**
 * Convert an upstream Anthropic error object into an HttpError.
 * @param {*} err
 * @returns {HttpError}
 */
function upstreamError(err) {
	const type = err?.type;
	let status = 502;
	if (type === 'invalid_request_error') status = 400;
	else if (type === 'authentication_error') status = 401;
	else if (type === 'permission_error') status = 403;
	else if (type === 'not_found_error') status = 404;
	else if (type === 'rate_limit_error') status = 429;
	else if (type === 'overloaded_error') status = 529;
	return bad(err?.message ?? (typeof err === 'string' ? err : JSON.stringify(err)), status);
}

/**
 * Stream/non-stream adapter for `POST /chat/completions` -> Anthropic Messages API.
 *
 * @param {OpenAI.ChatCompletionRequest} body
 * @param {AiChatBackend.SSEProxyTarget} target
 * @param {?string} logPath
 * @param {AiChatBackend.RouteContext} ctx
 * @param {Array<Function>} [moderationHandlers]
 * @param {{new_cached: string[]}} [firstChunk]
 * @returns {Promise<void>}
 */
export async function anthropicProxyHandler(body, target, logPath, ctx, moderationHandlers, firstChunk) {
	const converted = convertAnthropicRequest(body);

	let base = target.url;
	if (!base.endsWith('/')) base += '/';

	const traceBody = target.trace ? JSON.stringify(converted) : null;
	const pm = new ProxyResumeManager(ctx, traceBody, target.trace && logPath, target);
	ctx.res.once('close', () => pm.end());

	const blocks = new Map();
	let toolCallIndex = 0;
	let reasoningIndex = 0;
	const rawUsage = {};
	let finishReason = null;
	let nativeFinishReason = null;

	const sumDelta = {};
	const completion = Object.assign(pm.completion, {
		object: 'chat.completion.chunk',
		choices: [{index: 0, delta: sumDelta}],
	});

	/**
	 * Write one `chat.completion.chunk` frame.
	 * @param {object} delta delta payload of the single choice.
	 * @param {object} [extra] extra top-level chunk fields (e.g. `usage`).
	 */
	const emit = (delta, extra = {}) => {
		if (!pm.req) {
			extra.resumable = pm.begin(extra.id ?? 'chatcmpl-' + Date.now(), firstChunk);
		}

		pm.send(JSON.stringify({choices: [{index: 0, delta}], ...extra}));

		applyDelta(sumDelta, delta);
		Object.assign(completion, extra);
	};

	/**
	 * Record first-token / reasoning-end timestamps on `resumable`.
	 * @param {boolean} isOutput true for text/tool output (marks reasoning end).
	 * @returns {object | undefined}
	 */
	const markTiming = (isOutput) => {
		const resumable = pm.completion.resumable;
		if (!resumable) return undefined;
		let extra;
		const now = Date.now();
		if (null == resumable.ft) {
			resumable.ft = resumable.now = now;
			extra = {resumable};
		}
		if (isOutput && null == resumable.re) {
			resumable.re = resumable.now = now;
			extra = {resumable};
		}
		return extra;
	};

	const start = Date.now();
	let nonStreamHandled = false;

	try {
		await sseFetch(base + 'messages', {
			agent: getProxyAgent(target.proxy),
			signal: pm.abort.signal,
			headers: {
				'Content-Type': 'application/json',
				'x-api-key': target.authorization,
				'anthropic-version': ANTHROPIC_VERSION,
				...target.headers,
			},
			body: createJsonStream(converted),
		}, (event, eventName) => {
			if (eventName === '\0') {
				if (event.type === 'error' || event.error) throw upstreamError(event.error ?? event);
				const resp = convertAnthropicResponse(event);
				if (firstChunk) Object.assign(resp, firstChunk);
				completion.usage = resp.usage;
				nonStreamHandled = true;
				log('非流响应', pm.keyId, resp.id, {
					latency: Date.now() - start,
					...resp.usage,
				});
				ctx.res.writeHead(200, {'Content-Type': 'application/json'});
				ctx.res.end(JSON.stringify(resp));
				return;
			}

			const type = event.type ?? eventName;
			if (type === 'error' || event.error) throw upstreamError(event.error ?? event);

			switch (type) {
				case 'message_start': {
					const msg = event.message ?? {};
					if (msg.usage) Object.assign(rawUsage, msg.usage);
					emit({role: 'assistant'}, {
						id: msg.id ?? 'chatcmpl-' + Date.now(),
						model: msg.model,
						created: Math.floor(Date.now() / 1000),
					});
					break;
				}

				case 'content_block_start': {
					const block = event.content_block ?? {};
					const idx = event.index;

					if (block.type === 'thinking') {
						const rdIndex = reasoningIndex++;
						blocks.set(idx, {type: 'thinking', rdIndex});
						if (block.thinking || block.signature) {
							const extra = markTiming(false);
							emit({
								reasoning_details: [{
									index: rdIndex,
									type: 'reasoning.text',
									format: 'anthropic-claude-v1',
									...(block.thinking ? {text: block.thinking} : {}),
									...(block.signature ? {signature: block.signature} : {}),
								}],
							}, extra);
						}
					} else if (block.type === 'redacted_thinking') {
						const rdIndex = reasoningIndex++;
						blocks.set(idx, {type: 'redacted_thinking', rdIndex});
						const extra = markTiming(false);
						emit({
							reasoning_details: [{
								index: rdIndex,
								type: 'reasoning.encrypted',
								format: 'anthropic-claude-v1',
								data: block.data,
							}],
						}, extra);
					} else if (block.type === 'text') {
						blocks.set(idx, {type: 'text'});
						if (block.text) {
							const extra = markTiming(true);
							emit({content: block.text}, extra);
						}
					} else if (block.type === 'tool_use') {
						const tcIndex = toolCallIndex++;
						blocks.set(idx, {type: 'tool_use', tcIndex, hasArgs: false});
						const extra = markTiming(true);
						emit({
							tool_calls: [{
								index: tcIndex,
								id: block.id,
								type: 'function',
								function: {
									name: block.name,
									arguments: '',
								},
							}],
						}, extra);
					}
					break;
				}

				case 'content_block_delta': {
					const delta = event.delta ?? {};
					const blk = blocks.get(event.index);

					switch (delta.type) {
						case 'thinking_delta': {
							if (!blk) break;
							const extra = markTiming(false);
							emit({
								reasoning_details: [{
									index: blk.rdIndex,
									type: 'reasoning.text',
									format: 'anthropic-claude-v1',
									text: delta.thinking,
								}],
							}, extra);
							break;
						}
						case 'signature_delta': {
							if (!blk) break;
							emit({
								reasoning_details: [{
									index: blk.rdIndex,
									type: 'reasoning.text',
									format: 'anthropic-claude-v1',
									signature: delta.signature,
								}],
							});
							break;
						}
						case 'text_delta': {
							const extra = markTiming(true);
							emit({content: delta.text}, extra);
							break;
						}
						case 'input_json_delta': {
							if (!blk) break;
							if (delta.partial_json) blk.hasArgs = true;
							const extra = markTiming(true);
							emit({
								tool_calls: [{
									index: blk.tcIndex,
									function: {arguments: delta.partial_json},
								}],
							}, extra);
							break;
						}
					}
					break;
				}

				case 'content_block_stop': {
					const blk = blocks.get(event.index);
					if (blk?.type === 'tool_use' && !blk.hasArgs) {
						emit({
							tool_calls: [{
								index: blk.tcIndex,
								function: {arguments: '{}'},
							}],
						});
					}
					break;
				}

				case 'message_delta': {
					if (event.usage) Object.assign(rawUsage, event.usage);
					const stopReason = event.delta?.stop_reason;
					if (stopReason) {
						nativeFinishReason = stopReason;
						finishReason = STOP_REASON_MAP[stopReason] ?? 'stop';
					}
					break;
				}

				case 'message_stop': {
					const usage = convertUsage(rawUsage);
					const reason = finishReason ?? (sumDelta.tool_calls ? 'tool_calls' : 'stop');
					const data = {
						finish_reason: reason,
						...(nativeFinishReason ? {native_finish_reason: nativeFinishReason} : {}),
					};

					pm.send(JSON.stringify({choices: [{index: 0, ...data}], usage}));
					Object.assign(completion.choices[0], data);
					completion.usage = usage;
					break;
				}

				case 'ping':
					break;
			}
		});

		if (!nonStreamHandled && null == completion.choices[0].finish_reason) {
			throw bad('Upstream stream ended without message_stop', 502);
		}
	} catch (err) {
		pm.onError(err);
		await moderationHandlers?.[1]?.(err);
	} finally {
		pm.end(true);
		await moderationHandlers?.[2]?.(completion);
	}
}
