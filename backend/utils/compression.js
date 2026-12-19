import {bakeSchema, decodeMsg, encodeMsg} from "@roj234/msgpack";
import {brotliCompress, brotliDecompressSync, constants} from 'node:zlib';
import {DB_COMPRESS_LEVEL, DB_COMPRESS_MIN_SIZE} from "../config.js";
import {compressBase64, compressStr, decompressStr} from "./cmplIdCompression.js";

// 注意，这些schema只能追加，规则和protobuf相同
const finish_reason = ["finish_reason", null, ["stop", "length", "tool_calls", "error", "interrupt"]];
const tool_schema = [];
tool_schema.push(
	"id",
	["type", null, ["function"]],
	["function", ["name", "arguments"]],
	["result",
		[
			"time", "content", "success", "duration",
			["delegatedCalls", tool_schema],
		],
	],
);

const message_schema = [];
message_schema.push(
	["role", null, ["system", "user", "assistant"]],
	"model",
	["content",
		[
			["type", null, ["text", "image_url", "input_audio"]],
			"text",
			["image_url", [["url", [
				["$", null, ["BlobH"]],
				"hash",
				"type",
				"name",
				"size",
				"lastModified"
			],]]],
			["input_audio", ["data", "format"]]
		]
	],
	["think",
		[
			"duration",
			"content",
			["format", null, ["r", "rc", "mthink"]]
		]
	],
	finish_reason,
	["reasoning_details",
		[
			"index",
			["type", null, ['reasoning.text','reasoning.summary','reasoning.encrypted']],
			"text",
			["format", null, ['unknown', 'openai-responses-v1', 'xai-responses-v1', 'anthropic-claude-v1', 'google-gemini-v1']],
			"data", "signature", "summary"
		]
	],
	["tool_calls", tool_schema],
	// 保留旧槽位供独立迁移脚本解码，委托调用以前也是消息结构。
	["tool_responses", ["time", "content", "success", "duration", ["delegatedCalls", message_schema]]],
	"label",
	"parent",
	"folded",
	"foldGroup",
);
const conversation_schema = [];
conversation_schema.push(
	"activatedModules", "tools", "grantedTools",
	"bm_leaf",
	"resumeParent", "resumeId",
	"callback", "contextUsage",
	// FileSystem
	["mnt", conversation_schema],
	["fs_type", null, ['db', 'api', 'local', 'config', 'opfs', 'vfs']],
	"fs_base", "fs_server", "fs_builtin",
	["fs_events",
		[
			"runId",
			"type",
			"pid",
			"explanation",
			"cwd",
			"start"
		]
	],
	// subagent
	"presets", "overrides",
	"sa_notify", "sa_async",
	// inject message
	["pendingMessages", message_schema],

	// 只能追加。。
	"fs_readonly",
);
const log_schema = [
	"model", "request_id", "provider",
	"input_tokens", "output_tokens", "reasoning_tokens", "cached_tokens", "cache_write_tokens",
	"duration", "latency",
	finish_reason,
	"cost",
	["currency", null, ["USD", "CNY"]],
	"usage"
];
const preset_kvs_schema = [
	"provider",
	"endpoint",
	"accessToken",
	"streamDuplex",
	"useRefs",
	"sessionIdField",
	"userIdField",
	"userId",
	"model",
	"mode",
	"template",
	"max_completion_tokens",
	"modalities",
	"forceThink",
	"imageLongLimit",
	"imageSizeLimit",
	"reasoning",
	"reasoningEffort",
	"reasoningBudget",
	"canPrefill",
	"prefillPath",
	"stripCoT",
	"reasoningTogglePath",
	"reasoningEffortPath",
	"jsonSupport",
	"additionalBody",
	"maxContext",
	"temperature",
	"top_p",
	"top_k",
	"min_p",
	"frequency_penalty",
	"presence_penalty",
	"stop",
	"antiSlop",
	"logit_bias"
];

const mcp_kvs_schema = [
	"name",
	"url",
	"key",
	"desc",
	"hidden",
	"prefix",
];

const assistant_kvs_schema = [
	...conversation_schema,
	['messages', message_schema]
]

bakeSchema(conversation_schema);
bakeSchema(message_schema);
bakeSchema(log_schema);
bakeSchema(preset_kvs_schema);
bakeSchema(mcp_kvs_schema);
bakeSchema(assistant_kvs_schema);

export const KNOWN_KVS = {
	'preset': preset_kvs_schema,
	'mcp': mcp_kvs_schema,
	'assistant': assistant_kvs_schema
}

const LOG_RESP_DICT = ['chatcmpl-', 'gen-', 'resp_'];

export function deserializeRow(row, decompression = decompressGeneric) {
	const {data, meta, ...rest} = row;
	let v;

	if (data == null) {
		v = rest;
	} else {
		v = decompression(data);
		for (const key in rest) {
			if (null == v[key]) v[key] = rest[key];
		}
	}

	if (meta != null) v.meta = decompressGeneric(meta);

	return v;
}

/**
 *
 * @param {Uint8Array|string} data
 * @param {Object} [schema = null]
 * @return {Object}
 */
function decompressIfNeeded(data, schema) {
	// 0xC1 是 msgpack 的保留字
	if (data[0] === 0xC1) data = brotliDecompressSync(data.subarray(1));
	return decodeMsg(data, {schema});
}

/**
 *
 * @param {Object} data
 * @param {Object} [schema = null]
 * @return {Buffer|Promise<Buffer>}
 */
function compressIfEnabled(data, schema) {
	let packed = encodeMsg(data, schema);

	if (packed.length > DB_COMPRESS_MIN_SIZE) {
		return new Promise((resolve, reject) => {
			brotliCompress(packed, {
				params: {
					[constants.BROTLI_PARAM_QUALITY]: DB_COMPRESS_LEVEL,
				},
			}, (error, compressed) => {
				if (error) return reject(error);

				if (compressed.length + 1 < packed.length) {
					const header = Buffer.allocUnsafe(1);
					header[0] = 0xC1;
					resolve(Buffer.concat([header, compressed]));
				} else {
					resolve(packed);
				}
			});
		});
	}

	return packed;
}

const RD_KEYS = ['signature', 'data', 'id'];
const RD_DICT = ['rs_'];

export const compressMessage = (data) => {
	const details = data?.reasoning_details;
	if (Array.isArray(details)) {
		const reasoning_details = details.map(item => ({...item}));
		for (const item of reasoning_details) {
			for (const key of RD_KEYS) {
				const data = item[key];
				if (typeof data === 'string') item[key] = key === 'id' ? compressStr(data, RD_DICT) : compressBase64(data);
			}
		}
		data = {...data, reasoning_details};
	}
	return compressIfEnabled(data, message_schema)
};
/** @param {Uint8Array|Object} data */
export const decompressMessage = (data) => {
	const item = decompressIfNeeded(data, message_schema);
	const details = item?.reasoning_details;
	if (Array.isArray(details)) {
		for (const item of details) {
			for (const key of RD_KEYS) {
				const data = item[key];
				if (Array.isArray(data)) item[key] = decompressStr(data, RD_DICT);
			}
		}
	}
	return item;
};

export const compressConversation = (data) => compressIfEnabled(data, conversation_schema);
/** @param {Uint8Array|Object} data */
export const decompressConversation = (data) => decompressIfNeeded(data, conversation_schema);

export const compressKVS = (data, key) => compressIfEnabled(data, KNOWN_KVS[key]);
export const decompressorKVS = key => data => decompressIfNeeded(data, KNOWN_KVS[key]);

export const compressLog = (data) => {
	const reqId = data.request_id;
	if (typeof reqId === 'string') data.request_id = compressStr(reqId, LOG_RESP_DICT);
	return compressIfEnabled(data, log_schema);
};
/** @param {Uint8Array|Object} data */
export const decompressLog = (data) => {
	const item = decompressIfNeeded(data, log_schema);
	const reqId = item.request_id;
	if (Array.isArray(reqId)) item.request_id = decompressStr(reqId, LOG_RESP_DICT);
	return item;
};

export const compressGeneric = compressIfEnabled;//(data) => compressIfEnabled(data, generic_schema);
/** @param {Uint8Array|Object} data */
export const decompressGeneric = decompressIfNeeded;//(data) => decompressIfNeeded(data, generic_schema);