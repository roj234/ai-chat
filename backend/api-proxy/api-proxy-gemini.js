import {randomUUID} from 'node:crypto';
import {applyDelta, sseFetch} from '/common/fetch-utils.js';
import {getProxyAgent} from "../utils/fetch-hook.js";
import {createJsonStream} from "/common/StreamJsonSerializer.js";
import {ProxyResumeManager} from "./api-proxy-resume.js";
import {HttpError} from "../app.js";

/**
 * Create an error tagged with the HTTP status the route handler should answer with.
 * @param {string} message
 * @param {number} [status=400]
 */
const bad = (message, status = 400) => new HttpError(status, message);

// ============================================================================
// region Request translation (Chat Completions -> Gemini generateContent)
// ============================================================================

const FINISH_REASON_MAP = {
	STOP: 'stop',
	MAX_TOKENS: 'length',
	CONTINUATION: 'length',
	SAFETY: 'content_filter',
	RECITATION: 'content_filter',
	LANGUAGE: 'content_filter',
	BLOCKLIST: 'content_filter',
	PROHIBITED_CONTENT: 'content_filter',
	SPII: 'content_filter',
	IMAGE_SAFETY: 'content_filter',
	IMAGE_PROHIBITED_CONTENT: 'content_filter',
	IMAGE_RECITATION: 'content_filter',
	NO_IMAGE: 'stop',
	OTHER: 'stop',
	MALFORMED_FUNCTION_CALL: 'error',
	UNEXPECTED_TOOL_CALL: 'error',
	TOO_MANY_TOOL_CALLS: 'error',
	MISSING_THOUGHT_SIGNATURE: 'error',
	MALFORMED_RESPONSE: 'error',
};

const DATA_URL_RE = /^data:([^;,]+)(?:;base64)?,([\s\S]*)$/;

const AUDIO_MIME = {
	wav: 'audio/wav',
	mp3: 'audio/mpeg',
	m4a: 'audio/mp4',
	ogg: 'audio/ogg',
	flac: 'audio/flac',
	webm: 'audio/webm',
	pcm16: 'audio/L16',
};

const IMAGE_MIME = {
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	webp: 'image/webp',
	gif: 'image/gif',
	heic: 'image/heic',
	heif: 'image/heif',
	avif: 'image/avif',
};

/**
 * 把一个 URL 转成 Gemini 的媒体 Part。
 * @param {string} url
 * @param {'image'|'file'} kind
 * @returns {object}
 */
function convertImageUrl(url, kind) {
	if (url instanceof Blob) return {inlineData: {mimeType: url.type, data: url}};

	if (typeof url !== 'string' || !url) throw bad(`Missing ${kind} url`);

	const m = DATA_URL_RE.exec(url);
	if (m) return {inlineData: {mimeType: m[1], data: m[2].replace(/\s/g, '')}};

	/*if (url.startsWith('gs://') || url.startsWith('files/') || /\/v1beta\/files\//.test(url)) {
		const ext = url.split(/[?#]/)[0].split('.').pop()?.toLowerCase();
		const mimeType = kind === 'image' ? IMAGE_MIME[ext] : undefined;
		return {fileData: {fileUri: url, ...(mimeType ? {mimeType} : {})}};
	}*/

	throw bad(`Unsupported ${kind} url (only data: URLs and Files API URIs are accepted)`);
}

const MAP = {
	frequency_penalty: 'frequencyPenalty',
	presence_penalty: 'presencePenalty',
	stop: 'stopSequences',
	temperature: 'temperature',
	top_p: 'topP',
	top_k: 'topK',
	//n: 'candidateCount',
	seed: 'seed'
};

function convertParts(content, parts, role) {
	if (typeof content === 'string') parts.push({text: content});
	else if (!Array.isArray(content)) throw bad(`Unsupported ${role} content`);
	else content.forEach((part) => {
			switch (part.type) {
				default:
					throw bad(`Unsupported ${role} content part: ${part.type}`);
				case 'text':
					parts.push({text: part.text});
				break;
				case 'image_url':
					parts.push(convertImageUrl(part.image_url?.url, 'image'));
				break;
				case 'input_audio': {
					const fmt = part.input_audio?.format;
					parts.push({
						inlineData: {
							mimeType: AUDIO_MIME[fmt] ?? `audio/${fmt}`,
							data: part.input_audio?.data,
						}
					});
					break;
				}
			}
		});
}

const FORMAT = 'google-gemini-v1';

/**
 * @param {OpenAI.ChatCompletionRequest} body validated inbound body.
 * @returns {Object}
 */
export function convertGeminiRequest(body) {
	if ('n' in body && body.n !== 1) throw bad('n > 1 is not supported');

	const generationConfig = {
		thinkingConfig: { includeThoughts: true }
	}

	const toolIdToName = {};

	/**
	 * @param {OpenAI.Message} m
	 * @returns {Array<object>} one or more Responses input items.
	 */
	function convertMessage(m) {
		const content = m.content;
		const role = m.role;
		if (role === 'tool') {
			const id = m.tool_call_id;
			const name = toolIdToName[id];
			if (!name) throw bad(`Unknown tool_call_id: ${id}`);

			let response, parts;
			if (typeof content === 'string') {
				response = {output: content};
			} else {
				const blocks = [];
				convertParts(content, blocks, role);
				// FunctionResponse.parts accepts media only.
				const texts = blocks.filter(p => 'text' in p).map(p => p.text);
				response = texts.length ? {output: texts.join('\n')} : {status: 'ok'};
				const media = blocks.filter(p => !('text' in p));
				if (media.length) parts = media;
			}

			return {
				parts: [{
					functionResponse: {
						id,
						name,
						response,
						parts
					}
				}],
				role: 'user'
			}
		}

		const parts = [];
		const signatures = [];

		const details = m.reasoning_details;
		if (details) {
			for (const detail of details) {
				if (detail.format === FORMAT) {
					if (detail.type === 'reasoning.encrypted') {
						signatures.push(detail.data);
						break;
					}
				}
			}
		}

		if (content) {
			convertParts(content, parts, role);
		}

		const isModel = role === 'assistant';

		const toolCalls = m.tool_calls;
		if (toolCalls?.length) {
			for (let i = 0; i < toolCalls.length; i++){
				const call = toolCalls[i];
				const id = call.id;
				const name = call.function.name;
				toolIdToName[id] = name;
				const arg = {
					functionCall: { args: JSON.parse(call.function.arguments), id, name },
				};

				if (i === 0) arg.thoughtSignature = signatures[0] || 'skip_thought_signature_validator';

				parts.push(arg);
			}
		} else if (signatures.length && isModel) {
			const isImage = p => p.inlineData?.mimeType?.startsWith('image/');

			if (parts.some(isImage)) {
				let j = 0;
				for (let i = 0; i < parts.length; i++){
					const part = parts[i];
					if (i === 0 || isImage(part)) {
						if (signatures[j]) part.thoughtSignature = signatures[j];
						else throw bad('Signature count mismatch');
						j++;
					}
				}
			} else {
				const last = parts.at(-1);
				if (last) last.thoughtSignature = signatures[0];
			}
		}

		if (!parts.length) throw bad('Empty message');
		return {
			role: isModel ? 'model' : 'user',
			parts
		};
	}

	const messages = body.messages;
	const out = {generationConfig,};

	let pos = 0;
	if (messages[0].role === 'system') {
		pos = 1;
		out.systemInstruction = { parts: convertMessage(messages[0]).parts };
	}
	out.contents = messages.slice(pos).map(convertMessage);

	for (const key in MAP) {
		const val = body[key];
		if (val !== undefined) generationConfig[MAP[key]] = val;
	}

	const tokens = body.max_completion_tokens ?? body.max_tokens;
	if (tokens) generationConfig.maxOutputTokens = tokens;

	if (body.logprobs) { generationConfig.responseLogprobs = true; generationConfig.logprobs ??= body.logprobs; }

	const reasoningEffort = body.reasoning_effort ?? body.reasoning?.effort;
	if (reasoningEffort != null) {
		generationConfig.thinkingConfig.thinkingLevel = reasoningEffort.toUpperCase();
	} else {
		const reasoningMaxTokens = body.thinking_budget_tokens ?? body.reasoning?.max_tokens;
		if (reasoningMaxTokens != null) {
			generationConfig.thinkingConfig.thinkingBudget = reasoningMaxTokens;
		}
	}

	if (body.tools) {
		out.tools = [{
			functionDeclarations: body.tools.map((tool) => {
				if (!tool.function?.name) throw bad('Only function tools supported');
				const fn = tool.function;
				return {
					name: fn.name,
					description: fn.description,
					parametersJsonSchema: fn.parameters
				};
			})
		}];
	}

	const toolChoice = body.tool_choice;
	out.toolConfig = {
		functionCallingConfig: { mode: 'AUTO' },
		//includeServerSideToolInvocations: true
	};

	if (toolChoice != null) {
		let fcc;

		switch (toolChoice) {
			default: {
				// gemini 是可以配置多个工具名称的
				if (typeof toolChoice === 'object' && toolChoice.type === 'function')
					fcc = { allowedFunctionNames: [ toolChoice.function.name ], mode: 'ANY' };
				else
					throw bad('Invalid tool_choice');
			}
			break;
			case 'none': fcc = { mode: 'NONE' }; break;
			case 'auto': fcc = { mode: 'AUTO' }; break;
			case 'required': fcc = { mode: 'ANY' }; break;
			// AUTO + 约束解码
			case 'strict': fcc = { mode: 'VALIDATED' }; break;
		}

		out.toolConfig = {functionCallingConfig: fcc};
	}

	if (body.parallel_tool_calls === false) {
		throw bad('Unsupported parallel_tool_calls');
	}

	const format = body.response_format;
	if (format) {
		if (format.type === 'text') {
			generationConfig.responseMimeType = 'text/plain';
		}
		else if (format.type === 'json_object') {
			generationConfig.responseMimeType = 'application/json';
		}
		else if (format.type === 'json_schema') {
			generationConfig.responseMimeType = 'application/json';
			generationConfig.responseJsonSchema = format.json_schema.schema;
		}
		else throw bad('Unsupported response_format');
	}

	return out;
}

// ============================================================================
// endregion
// ============================================================================

// ============================================================================
// region Response translation (Gemini -> Chat Completions)
// ============================================================================

/**
 * @param {object} usage
 * @returns {OpenAI.OpenRouter.ResponseUsage | undefined}
 */
function convertUsage(usage) {
	const prompt = usage.promptTokenCount ?? 0;
	const candidates = usage.candidatesTokenCount ?? 0;
	const thoughts = usage.thoughtsTokenCount ?? 0;
	const completion = candidates + thoughts;

	return {
		prompt_tokens: prompt,
		completion_tokens: completion,
		total_tokens: usage.totalTokenCount ?? prompt + completion,
		prompt_tokens_details: {cached_tokens: usage.cachedContentTokenCount ?? 0},
		completion_tokens_details: {reasoning_tokens: thoughts},
	};
}

/**
 * 把上游的 error 对象转成带状态的异常。
 * @param {*} err
 * @returns {Error & {status: number}}
 */
function upstreamError(err) {
	const code = Number(err?.code);
	const status = code >= 400 && code < 600 ? code : 502;
	return bad(err?.message ?? (typeof err === 'string' ? err : JSON.stringify(err)), status);
}

/**
 * Stream adapter for `POST /chat/completions` -> Gemini generateContent.
 *
 * @param {Object} body
 * @param {AiChatBackend.SSEProxyTarget} target
 * @param {?string} logPath
 * @param {AiChatBackend.RouteContext} ctx
 * @param {AiChatBackend.ModerationHandler} [moderationHandlers]
 * @param {{new_cached: string[]}} [firstChunk]
 * @returns {Promise<void>}
 */
export async function geminiProxyHandler(body, target, logPath, ctx, moderationHandlers, firstChunk) {
	const {stream, model} = body;
	if (body.stream !== true) throw bad("Non-streaming gemini API is not supported yet");
	const converted = convertGeminiRequest(body);

	if (body.noContentFilter === true) {
		converted.safetySettings = [
			//{category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_MEDIUM_AND_ABOVE"},
			//{category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_MEDIUM_AND_ABOVE"},
			{category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "OFF"},
			//{category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_MEDIUM_AND_ABOVE"},
			{category: "HARM_CATEGORY_JAILBREAK", threshold: "OFF"},
		];
	}

	let base = target.url;
	if (!base.endsWith('/')) base += '/';
	const endpoint = stream
		? `models/${model}:streamGenerateContent?alt=sse`
		: `models/${model}:generateContent`;

	const pm = new ProxyResumeManager(ctx, converted, target.trace && logPath, target);
	ctx.res.once('close', () => pm.end());

	let toolCallIndex = 0;
	let signatureIndex = 0;

	const sumDelta = {};
	const completion = Object.assign(pm.completion, {
		object: 'chat.completion.chunk',
		choices: [{index: 0, delta: sumDelta}],
	});

	/**
	 * Write one `chat.completion.chunk` frame.
	 * @param {object} delta delta payload of the single choice.
	 * @param {object} [extra] extra top-level chunk fields (e.g. `usage`).
	 * @returns {void}
	 */
	const emit = (delta, extra = {}) => {
		if (!pm.req) {
			extra.resumable = pm.begin(extra.id, firstChunk);
		}

		pm.send(JSON.stringify({ choices: [{index: 0, delta}], ...extra }));

		applyDelta(sumDelta, delta);
		Object.assign(completion, extra);
	};

	let usage;
	try {
		await sseFetch(base+endpoint, {
			//key: target.authorization,
			agent: getProxyAgent(target.proxy),
			signal: pm.abort.signal,
			headers: {
				'Content-Type': 'application/json',
				'x-goog-api-key': target.authorization,
				...target.headers
			},
			body: createJsonStream(converted)
		}, (event, eventName) => {
			if (event.error) throw upstreamError(event.error);

			const blockReason = event.promptFeedback?.blockReason;
			if (blockReason) {
				throw bad(`Prompt blocked by ${blockReason}`, 400);
			}

			if (!completion.id) {
				const id = event.responseId ?? 'chatcmpl-'+Date.now();
				emit({}, { id, model: event.modelVersion });
			}

			const usageMetadata = event.usageMetadata;
			if (usageMetadata) {
				usage = convertUsage(usageMetadata);
				if (completion.choices[0].finish_reason && usage) emit({}, {usage});
			}

			const candidate = event.candidates?.[0];
			if (!candidate) return;

			let extra;

			const resumable = pm.completion.resumable;
			if (null == resumable.ft) {
				resumable.ft = resumable.now = Date.now();
				extra = { resumable };
			}

			for (const part of candidate.content?.parts ?? []) {
				const thoughtSignature = part.thoughtSignature;
				if (thoughtSignature) {
					emit({
						reasoning_details: [{
							index: signatureIndex++,
							type: 'reasoning.encrypted',
							format: FORMAT,
							data: thoughtSignature,
						}]
					}, extra);
				}

				if (part.functionCall) {
					const call = part.functionCall;
					const index = toolCallIndex++;
					const id = call.id ?? `call_${randomUUID()}`;

					emit({
						tool_calls: [{
							index,
							id,
							type: 'function',
							function: {
								name: call.name,
								arguments: JSON.stringify(call.args ?? {}),
							}
						}]
					}, extra);
				}

				if (part.thought) {
					// 总结思维链不需要回传
					// emit({ reasoning: part.text }, extra);

					emit({
						reasoning_details: [{
							index: 0,
							type: 'reasoning.text',
							format: FORMAT,
							text: part.text,
						}]
					}, extra);
				} else {
					if (part.text) {
						const resumable = pm.completion.resumable;
						if (null == resumable.re)
							resumable.re = resumable.now = Date.now();

						emit({content: part.text}, extra);
					}
				}

				if (part.inlineData) {
					emit({
						images: [{
							type: 'image_url',
							image_url: {url: `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`},
						}]
					}, extra);
				}
			}

			const finishReason = candidate.finishReason;
			if (finishReason && finishReason !== 'FINISH_REASON_UNSPECIFIED') {
				let finish_reason = FINISH_REASON_MAP[finishReason];
				if (toolCallIndex && finish_reason === 'stop') finish_reason = 'tool_calls';

				const data = {
					finish_reason,
					native_finish_reason: finishReason,
				}

				const continuationToken = candidate.continuationToken;
				if (finishReason === "CONTINUATION" && continuationToken) {
					// 尚未实现
					/*data.delta = {
						reasoning_details: [{
							type: 'reasoning.encrypted',
							format: 'google-gemini-v1',
							data: continuationToken,
						}]
					}*/
				}

				pm.send(JSON.stringify({ choices: [{index: 0, ...data}], usage }));
				Object.assign(completion.choices[0], data);
				completion.usage = usage;
			}
		});

		if (null == completion.choices[0].finish_reason)
			throw bad('Upstream stream ended without response.completed', 502);
	} catch (err) {
		pm.onError(err);
		await moderationHandlers?.[1]?.(err);
	} finally {
		pm.end(true);
		await moderationHandlers?.[2]?.(completion);
	}
}
