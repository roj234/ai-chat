import {prettyError} from "/src/utils/utils.js";
import {config} from "/src/states.js";
import {provider_presets} from "/media/provider_presets.js";
import {DI_settings, onLoad} from "/src/hooks.js";
import {openModal, showToast} from "/src/components/Layer.js";
import {jsonEval, jsonGet} from "unconscious/common/json-schema-utils.js";
import {applyDelta, sseFetch} from "/common/fetch-utils.js";
import {highlightJsonLike} from "/src/markdown/highlight.js";
import {AsyncButton} from "/src/components/AsyncButton.jsx";
import {renderMarkdownToElement} from "/src/markdown/markdown.js";
import {$unwatch, $watch, unconscious} from "unconscious";
import {models, updateModels} from "/src/presets.js";
import {resolveDBRelativeURL} from "/src/database.js";
import {DocumentLink} from "./DocumentLink.js";

const EMPTY_WAV = `UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=`;
const EMPTY_BMP = `Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAAATCwAAEwsAAAAAAAAAAAAA/wAAAA==`;
// 你肯定不知道我怎么做出来的
const EMPTY_MP4 = `AAAAHGZ0eXBpc29tAAACAGlzb21pc28ybXA0MQAAAB9tZGF03ABMYXZjNjEuMy4xMDAAAjBADgEYIAcAAAEybW9vdgAAASp0cmFrAAABIm1kaWEAAAAgbWRoZAAAAAAAAAAAAAAAAAAAH0AAAAQIVcQAAAAAAPptaW5mAAAA8nN0YmwAAAB+c3RzZAAAAAAAAAABAAAAbm1wNGEAAAAAAAAAAQAAAAAAAAAAAAEAEAAAAAAfQAAAAAAANmVzZHMAAAAAA4CAgCUAAQAEgICAF0AVAAAAAAAfQAAABZIFgICABRWIVuUABoCAgAECAAAAFGJ0cnQAAAAAAAAfQAAABZIAAAAgc3R0cwAAAAAAAAACAAAAAQAABAAAAAABAAAACAAAABxzdHNjAAAAAAAAAAEAAAABAAAAAgAAAAEAAAAcc3RzegAAAAAAAAAAAAAAAgAAABMAAAAEAAAAFHN0Y28AAAAAAAAAAQAAACQ=`;

onLoad((app) => {
	const DATALIST_ID = 'DL-providers';
	const owner = DI_settings.byId('endpoint');
	owner.append(<datalist id={DATALIST_ID}>
		{Object.entries(provider_presets).map(([k, v]) =>
			<option value={k} label={v}/>
		)}
	</datalist>);
	owner.children[0].setAttribute("list", DATALIST_ID);
});

let streamFlag;
let tokenUsage;
let maxTokensId = 'max_tokens';

/**
 *
 * @param {Record<string, any>} body
 * @param {number=} flag
 * @param {RegExp=} err1
 * @return {Promise<*>}
 */
const test = async (body, flag, err1) => {
	body.model = config.model;
	if (streamFlag) body.stream = true;
	body[maxTokensId] ??= 16;

	if (flag !== 2 && flag !== 4) {
		const [reasoningTogglePath, reasoningEnabledValue = 'true', reasoningDisabledValue = 'false'] = (config.reasoningTogglePath||"reasoning/enabled").split(",");
		jsonEval(body, reasoningTogglePath, "set", JSON.parse(flag === 3 ? reasoningEnabledValue : reasoningDisabledValue));
	}

	const additionalBody = config.additionalBody;
	if (additionalBody) Object.assign(body, additionalBody);

	let completion;
	let p = sseFetch(resolveDBRelativeURL(config.endpoint)+(config.mode === "chat" ? '/chat/completions' : '/completions'), {
		key: config.accessToken,
		body: JSON.stringify(body)
	}, (chunk, type) => {
		if (type === '\0') completion = chunk;
		else if (type == null) {
			if (!completion) completion = {};

			const {choices, ...rest} = chunk;
			completion.choices = applyDelta(completion.choices, choices);
			Object.assign(completion, rest);
		}

		const usage = chunk.usage;
		if (usage) {
			const cached = usage.prompt_tokens_details?.cached_tokens || 0;
			tokenUsage.in += usage.prompt_tokens - cached;
			tokenUsage.out += usage.completion_tokens;
			tokenUsage.cached += cached;
		}
	}).then(() => {
		let msg = completion?.choices?.[0];
		if (!msg) throw completion ? JSON.stringify(completion) : "Null Response";

		if (typeof flag === 'string') return err1(jsonGet(msg, flag))
		msg = msg.delta || msg.message;
		if (!msg) throw completion;
		return flag === 3 ? msg.content : flag === 2 || flag === 4 ? msg : msg.tool_calls || msg.content || msg.reasoning || msg.reasoning_content;
	});

	if (!flag) p = p.catch((err) => {
		if (err1 && JSON.stringify(err).match(err1)) return true;
	});

	return flag === 4 ? p : p.catch(e => null);
}

const reason_switch_keys = [
	[
		{ reasoning: { enabled: false },},
		""
	],
	[
		{ chat_template_kwargs: { enable_thinking: false },},
		"/chat_template_kwargs/enable_thinking"
	],
	[
		{ thinking: { type: "disabled" },},
		"/thinking/type,\"enabled\",\"disabled\""
	],
	[
		{ enable_thinking: false,},
		"/enable_thinking"
	],
];
const reason_budget_keys = [
	[
		{ thinking_budget_tokens: 1,},
		"thinking_budget_tokens,i"
	],
	[
		{ thinking_budget: 1,},
		"thinking_budget,i"
	],
	[
		{ reasoning: { max_tokens: 1 },},
		"reasoning.max_tokens,i"
	],
	[
		{ reasoning_effort: 'max',},
		""
	],
];

const max_token_keys = [
	[
		{ max_tokens: 16 },
		""
	],
	[
		{ max_completion_tokens: 16, },
		"/max_completion_tokens"
	],
];
const prefill_keys = [
	"", "prefix", "partial"
];

async function checkModelCapability() {
	maxTokensId = 'max_tokens';

	const hello = () => {return{
		messages: [{role: "user", content: "Hi"}]
	}};
	const isThinking = (json) => Object.keys(json).filter(key => json[key]).toString().includes("reason") || json.content.startsWith("<think>");

	const prevIn = tokenUsage.in;
	let manualUsage = false;

	let prevStream = streamFlag;
	streamFlag = true;

	let json = await test(hello(), 2);

	if (prevIn === tokenUsage.in) {
		config.additionalBody.stream_options = {
			include_usage: true
		}

		await test(hello(), 2);

		if (prevIn === tokenUsage.in) {
			delete config.additionalBody.stream_options;
		} else {
			manualUsage = true;
		}
	}

	streamFlag = prevStream;

	let reasoning = '支持';

	const x = 352;
	const y = 768;
	const compute = `Compute ${x} * ${y} = ?`;

	found2: {
		for (const [v, k] of max_token_keys) {
			const body = {
				messages: [{role: "user", content: compute}],
				...v
			};

			config.maxTokensPath = k;

			try {
				if (await test(body, '/', (fn) => fn.finish_reason === 'length')) {
					maxTokensId = k || 'max_tokens';
					break found2;
				}
			} catch {}
		}

		config.maxTokensPath = '未知';
	}

	foundAny:
	if (isThinking(json)) {
		config.forceThink = null;

		for (const [v, k] of reason_switch_keys) {
			const body = hello();
			Object.assign(body, v);
			try {
				json = await test(body, 2);
			} catch {
				continue;
			}
			if (!isThinking(json)) {
				config.reasoningTogglePath = k;
				break foundAny;
			}
		}

		config.forceThink = true;
		reasoning = '无法关闭';
	} else {
		config.forceThink = false;
		reasoning = '无法开启';
	}

	let reasoningBudget = '不支持';
	if (config.forceThink !== false) {
		config.reasoningEffortPath = '';
		for (const [v, k] of reason_budget_keys) {
			const body = {
				messages: [{role: "user", content: compute}],
				...v
			}

			try {
				json = await test(body, 3);
			} catch {
				continue;
			}

			if (json) {
				config.reasoningEffortPath = k;
				reasoningBudget = k;
				break;
			}
		}
	}

	const checkPrefill = async () => {
		const CHECK = '```json\n{"greeting": ';
		for (const k of prefill_keys) {
			const body = {
				messages: [
					{ role: 'user', content: 'Hi' },
					{ role: 'assistant', content: CHECK, [k]: true },
				],
				[maxTokensId]: 32
			}
			try {
				let content = await test(body);
				if (content && (content.startsWith(CHECK) || content.trim()[0] === ("\"") || content.endsWith("```"))) {
					config.prefillPath = k;
					return config.canPrefill = true;
				}
			} catch {}
		}
		config.prefillPath = '';
		return config.canPrefill = false;
	};

	const get_time_tool = { type: 'function', function: { name: 'get_time', parameters: {
		type: "object",
		properties: {}
	} } };
	const get_weather_tool = { type: 'function', function: { name: 'get_local_weather', parameters: {
		type: "object",
		properties: {}
	} } };
	const results = await Promise.all([
		// tool call
		test({
			messages: [{
				role: 'user',
				content: [
					{ type: "text", text: "What time is now?" },
				],
			}],
			tools: [get_time_tool],
			//tool_choice: get_time_tool,
			[maxTokensId]: 50,
		}, 'message/tool_calls/0/function/name', (fn) => fn === 'get_time'),
		test({
			messages: [{
				role: 'user',
				content: [
					{ type: "text", text: "What time is now?" },
				],
			}],
			tools: [get_time_tool],
			tool_choice: 'none',
			[maxTokensId]: 50,
		}, 'message/tool_calls/0/function/name', (fn) => fn !== 'get_time'),
		test({
			messages: [{
				role: 'user',
				content: [
					{ type: "text", text: "What time is now?" },
				],
			}],
			tools: [get_time_tool, get_weather_tool],
			tool_choice: get_weather_tool,
			[maxTokensId]: 50,
		}, 'message/tool_calls/0/function/name', (fn) => fn === 'get_weather'),
		// audio
		test({
			messages: [{
				role: 'user',
				content: [
					{ type: "text", text: "What do you hear?" },
					{ type: 'input_audio', input_audio: { data: EMPTY_WAV, format: 'wav' } },
				],
			}],
		}, 0, /size|duration|time/i),
		// image
		test({
			messages: [{
				role: 'user',
				content: [
					{ type: "text", text: "What do you see?" },
					{ type: 'image_url', image_url: { url: "data:image/bmp;base64,"+EMPTY_BMP } },
				],
			}],
		}, 0, /size|1x1|width/i),
		// video
		test({
			model: config.model,
			messages: [{
				role: 'user',
				content: [
					{ type: "text", text: "What do you see?" },
					{ type: 'input_video', input_video: { data: EMPTY_MP4, format: 'mp4' } },
				],
			}],
		}, 0, /size|1x1|duration|time|width/i),
		// prefill
		checkPrefill(),
		// logprobs
		test({
			messages: [
				{ role: 'user', content: 'Hi' },
			],
			logprobs: true,
			top_logprobs: 2
		}, '/logprobs/content/0/logprob', (fn) => typeof fn === 'number'),
		// json object
		test({
			model: config.model,
			messages: [{ role: 'user', content: 'What is your name? Use ```json\n{ "name": ... }\n```.' }],
			response_format: { type: 'json_object', },
			[maxTokensId]: 50,
		}),
		// json schema
		test({
			model: config.model,
			messages: [{ role: 'user', content: 'What is your name?' }],
			response_format: {
				type: 'json_schema',
				json_schema: {
					name: 'my_schema',
					schema: { type: 'object',
						properties: {
							my_name_is: {type: 'string'},
						},
						required: ['my_name_is'],
						additionalProperties: false
					},
				},
			},
			[maxTokensId]: 50,
		}),
		test({
			model: config.model,
			messages: [{ role: 'user', content: 'What is your name?' }],
			response_format: {
				type: 'json_schema',
				json_schema: {
					name: 'my_schema',
					schema: {
						type: 'object',
						oneOf: [{
							properties: {
								next_field: { 'const': 'name' },
								name: {type: 'string'},
							},
							required: ['next_field', 'name']
						}, {
							properties: {
								next_field: { 'const': 'desc' },
								desc: {type: 'string'},
							},
							required: ['next_field', 'desc']
						}]
					},
				},
			},
			[maxTokensId]: 50,
		}),
	]);

	const isJson = (text, n) => {
		try {
			return null != JSON.parse(text)[n];
		} catch {
			return false;
		}
	}

	const title = "工具,工具选择(禁止),工具选择(指定),音频,图像,视频,预填充,logprobs,JSON对象,JSON Schema (严格),JSON Schema (完全),思考开关,思考预算,输出预算,需要声明usage".split(',');
	const modalities = [];
	if (results[0]) modalities.push("tool");

	config.toolChoiceSupport = 0;
	if (results[1]) config.toolChoiceSupport = 1;
	if (results[2]) config.toolChoiceSupport = 2;

	if (results[3]) modalities.push("audio");
	if (results[4]) modalities.push("image");
	if (results[5]) modalities.push("video");
	config.modalities = modalities;

	config.jsonSupport = 0;
	if ((results[8] = isJson(results[8], 'name'))) config.jsonSupport = 1;
	if ((results[9] = isJson(results[9], 'my_name_is'))) config.jsonSupport = 2;
	if ((results[10] = isJson(results[10], 'next_field'))) config.jsonSupport = 3;

	DI_settings.sync();

	results.push(reasoning);
	results.push(reasoningBudget);
	results.push(maxTokensId);
	results.push(manualUsage ? "是" : "否");

	return results.map((item, i) => title[i]+": "+(i>=11?item:(item?"支持":"不支持"))).join('\n');
}

const testModel = () => new Promise((resolve, reject) => {
	streamFlag = false;
	const isLegacyCompletionMode = config.mode !== "chat";
	const check = () => {
		tokenUsage = {
			in: 0,
			out: 0,
			cached: 0
		}
		test(isLegacyCompletionMode ? {
			prompt: "Hi",
		} : {
			messages: [{role: "user", content: "Hi"}],
		}, 4).then((msg) => {
			if (isLegacyCompletionMode) return resolve();

			const {content, ...rest} = msg;

			openModal({
				title: "连接成功",
				message: <>
					<div>模型响应：</div>
					{content && renderMarkdownToElement(<div className={"md"} />, content)}
					<div dangerouslySetInnerHTML={highlightJsonLike(rest)} />
					<div style="margin-top: 8px; opacity: 0.85;">
						点击【开始探测】将自动检测模型支持的各项能力并保存配置。<br/>
						预计消耗：输入 ~1200 tokens，输出 ~500 tokens<br/>
						文档：<DocumentLink href="documents/usage.md">为什么我选择自动检测？</DocumentLink>
					</div>
				</>,
				confirmMessage: "开始探测",
				onConfirm() {
					checkModelCapability().then((res) => {
						openModal({
							title: "模型能力探测完成",
							message: `配置已自动保存：\n\n${res}\n\n本次消耗：输入 ${tokenUsage.in} / 输出 ${tokenUsage.out} / 缓存 ${tokenUsage.cached} tokens`,
							onConfirm: null,
							onCancel: resolve
						})
					});
				},
				onCancel: resolve
			})
		}).catch(err => {
			console.error(err);
			let title = "连接失败";
			let disableRetry = streamFlag;
			const httpStatus = err.status;
			if (typeof httpStatus === 'number') {
				err = err.message;
				if (httpStatus === 402) {
					title = "账户余额不足 (402)";
					disableRetry = true;
				} else {
					title += ` (${httpStatus})`;
				}
			}
			const errstr = prettyError(err);

			openModal({
				title: title,
				message: <div dangerouslySetInnerHTML={highlightJsonLike(errstr)}/>,
				confirmMessage: disableRetry ? undefined : "以流式兼容模式重试",
				onConfirm: disableRetry ? undefined : () => {
					streamFlag = true;
					check();
				},
				onCancel: reject
			});
		});
	};
	check();
});

const testProvider = () => new Promise((resolve, reject) => {
	updateModels(true);
	const cb = () => {
		if (models.loading) return;
		$unwatch(models, cb);
		const error = models.error;
		if (error) {
			reject(error);
			showToast("获取模型列表失败\n" + prettyError(error), "error");
		} else {
			resolve();
			showToast(`成功获取 ${models.length} 个模型`, "ok");
		}
	};
	$watch(models, cb, false);
});

onLoad(() => {
	const target = DI_settings.byId("provider");
	const tab = DI_settings.byId("providerTab");
	target.insertBefore(<AsyncButton className={"btn ghost"} onClick={(target) => unconscious(tab)[0] === '/' ? testModel() : testProvider()}>测试</AsyncButton>, target.lastElementChild);
})