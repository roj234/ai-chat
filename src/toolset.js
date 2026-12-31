import {
	config,
	messages,
	onConversationLoaded,
	onConversationSwitchOut,
	PP_UNATTENDED,
	runningConversations,
	selectedConversation,
	updateMessageIf
} from "./states.js";
import {$state, $update, $watch, debugSymbol, unconscious} from "unconscious";
import {loadingBlock, prettyError} from "./utils/utils.js";

import "./toolset.css";
import {compileSchema, validateAndShowError} from "unconscious/common/json-schema-utils.js";
import {showToast} from "./components/Layer.js";
import {MCPClient} from "/common/MCPClient.js";
import {parseJson5} from "@roj234/stream-json";
import {highlightJsonLike} from "./markdown/highlight.js";
import {markMessageDirty} from "./database.js";
import {resolvePreset} from "./presets.js";
import {ONCE_EVENT} from "@roj234/shared";
import {stringCompare} from "/common/pure-utils.js";
import {escapeHtmlText} from "@roj234/shared/strings";

export const TOOL_NAME = debugSymbol("ToolName");
export const TOOL_IS_RUNNING = debugSymbol("Running");
//export const TOOL_LIST = debugSymbol("ToolList");
const TOOL_PARAM = debugSymbol("ToolArgumentCache");

// U+FF5C FULLWIDTH VERTICAL LINE
const TOOL_SANITIZER = /<\/?antml:|<\/?｜｜?DSML｜｜?|<\/?tool_(?:call|response)\b|<[|｜](?:im|begin|tool)_/;

/**
 * 常开模块
 * @type {Set<string>}
 */
export const defaultGroups = new Set(["Use"]);
/**
 * 工具集摘要，在调用后激活工具
 * @type {Record<string, {description: string | null, tools: string[], skill?: string, usable: boolean, systemPrompt: string, depend?: string[]}>}
 */
export const toolset = {};
/**
 * 根据工具摘要按需激活的工具元数据
 * @type {Record<string, OpenAI.Tool>}
 */
export const toolInfo = {};
/**
 * 工具脚本，调用后执行的代码都在这里
 * @type {Record<string, AiChat.FunctionToolImpl & { parameters?: OpenAI.ObjectSchema, default?: boolean }>}
 */
export const toolScriptRegistry = {};

export const inferAudioFormatFromBlob = blob => {
	let ext = blob.name || '';
	if (ext) {
		ext = ext.slice(ext.lastIndexOf('.')+1).toLowerCase();
		if (ext === 'wav' || ext === 'mp3') return ext;
	}

	const type = blob.type;
	const slice = type.slice(type.indexOf('/') + 1);
	return slice === 'mpeg' ? 'mp3' : slice || ext;
};

/**
 * 工具返回内容对象（通过这个接口可以返回图片、音频(WIP)等）
 * @type {OpenAI.ContentPart}
 */
export class ContentPart {
	constructor(content = []) {
		this.content = content;
	}

	text(text) {
		this.content.push({type: "text", text});
		return this;
	}
	image(image) {
		this.content.push({type: "image_url", image_url: {url: image}});
		return this;
	}
	audio(audio) {
		this.content.push({
			type: "input_audio",
			input_audio: {
				data: audio,
				format: inferAudioFormatFromBlob(audio)
			}
		});
		return this;
	}
}

const listUsableToolset = activatedModules => {
	const canIUse = (name) => {
		const ts = toolset[name];
		return (activatedModules.has(name) || ts.usable) && (!ts.depend || ts.depend.every(canIUse));
	};

	return Object.keys(toolset).filter( (name, idx) => {
		const ts = toolset[name];
		return !activatedModules.has(name) && ts.usable && (!ts.depend || ts.depend.every(canIUse));
	});
}

const NSLOOKUP = debugSymbol("Namespace-less Lookup");

toolset["Use"] = {description: "按需启用工具\n模型可以自行启用带 <i class=\"ri-apps-2-ai-line\"/> 图标的工具"};
toolScriptRegistry["Use"] = {
	default: true,
	reentrant: true,
	async script({modules}, response, conv) {
		let {tools, activatedModules} = conv;

		this.undo(response, conv);

		const newToolNames = [];

		response.modules = modules;
		// UIOnly
		response.newTools = newToolNames;

		try {
			const bak = new Set(activatedModules);
			for (const moduleName of modules) {
				if (!toolset[moduleName] || bak.has(moduleName))
					throw "Tool schema validation error:\n$.modules: value("+JSON.stringify(moduleName)+") must in "+JSON.stringify(listUsableToolset(bak));

				let {tools: toolArr, onActivated, depend} = toolset[moduleName];

				if (depend) depend.forEach(mod => {
					if (!activatedModules.has(mod)) modules.push(mod);
				})

				activatedModules.add(moduleName);
				if (onActivated) {
					toolArr = await onActivated(conv, response);
					toolArr = toolArr?.map(t => t.name || t) || [];
				}

				toolArr?.forEach(name => {
					if (!tools.has(name)) {
						tools.add(name);
						newToolNames.push(name);
					}
				});
			}
		} catch (e) {
			this.undo(response, conv);
			for (const moduleName of modules) activatedModules.delete(moduleName);
			throw e;
		}

		return "You can use these tools now: "+newToolNames.map(s => s.slice(s.lastIndexOf(":")+1)).join(", ");
	},

	renderer(context) {
		if (context.success === false) return;
		if (!context.content) return loadingBlock("等待调用结果……");

		const isRevoked = $state(!context.content.startsWith("You"));

		return (
			<div className={`skills`} class:revoked={isRevoked}>
				<div className="tool-label-group">
					<span>⚡ 获得新能力:</span>
					{context.newTools.map(t => (
						<span className="tool-tag">{t}</span>
					))}
				</div>

				<span style={{flex: 1}}></span>

				{() => unconscious(isRevoked) ? (
					<div className="revoked-status tool-label-group">
						<svg width="12" height="12" fill="none" stroke="currentColor" viewBox="0 0 24 24">
							<path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
						</svg>
						已撤销
					</div>
				) : (
					<button className="revoke-btn" onClick={() => {
						isRevoked.value = true;
						context.content = "Not allowed";
						this.undo(context, selectedConversation);
						$update(messages);
					}}>
						撤销
					</button>
				)}
			</div>
		);
	},
	undo({modules}, conv) {
		delete conv[NSLOOKUP];

		const {tools, activatedModules} = conv;
		if (!tools || !modules) return;

		tools.clear();
		for (const moduleName of modules) {
			activatedModules.delete(moduleName);
			toolset[moduleName]?.onDeactivated?.(conv);
		}
		activatedModules.forEach(name => toolset[name]?.tools?.forEach(name => tools.add(name)));
	}
};

/**
 *
 * @param {{tools: Set<string>, activatedModules: Set<string>}} conversation
 * @return {Promise<[OpenAI.Tool[], string]>}
 */
export const getAvailableTools = async (conversation) => {
	let {tools, activatedModules} = conversation;

	let outputTools = [];
	let systemPrompt = [];
	for (const name of activatedModules) {
		let prompt = toolset[name]?.systemPrompt;
		if (prompt) {
			if (typeof prompt === "function") prompt = prompt(conversation, outputTools);
			systemPrompt.push(prompt);
		}
	}
	systemPrompt = await Promise.all(systemPrompt);

	let tmpArr;
	if (activatedModules.has("Use") && (tmpArr = listUsableToolset(activatedModules)).length) {
		outputTools.push({
			type: "function",
			function: {
				name: "Use",
				description: "Activate extra toolset needed in current session. Do not call this if request can be answered directly or just topic related to it.\n\n" + (
					tmpArr.map(name => name+": "+toolset[name].description).join("\n")
				),
				parameters: {
					type: "object",
					properties: {
						modules: {
							type: "array",
							minItems: 1,
							items: { type: "string", enum: tmpArr },
						}
					},
					required: ["modules"]
				},
			}
		});
	}

	if (tools) {
		for (const name of tools) {
			const tool = toolInfo[name];
			if (!tool) throw '工具 '+name+' 不存在';
			outputTools.push(tool);
		}
	}

	return [outputTools.sort((a, b) => {
		return stringCompare(a.function.name, b.function.name);
	}), systemPrompt.filter(Boolean).join("\n")];
};

const convertToCamelCase = str => {
	if (str.match(/^(['"]).+\1$/)) {
		str = parseJson5(str);
	}
	return str.replace(/-([a-z])/g, (match, letter) => letter.toUpperCase())
};

const YAML_BLOCK = /^[>|][+-]?$/;

/**
 * 解析 YAML Frontmatter.
 *
 * YAML？我不知道什么是 112KB 的 js-yaml，这个函数只有几百字节，也只应该几百字节。
 * 它不支持类型转换锚点引用嵌套列表JSON文档分隔符……但够用
 * @param {string} content
 * @return {[Record<string, any>, string, number]}
 */
export const parseFrontmatter = content => {
	const metadata = {};
	let end;

	if (!content.startsWith("---\n") || (end = content.indexOf("\n---", 3)) < 0)
		return [metadata, content, 0];

	const body = content.slice(end + 4).trim();
	const stack = [
		[-1, metadata]
	];

	let ctx, prevIndent, container, prevKey, state;
	const handleIndent = (indent) => {
		while(1) {
			[prevIndent, container, prevKey, state] = ctx = stack.at(-1);
			if (indent >= prevIndent) break;
			stack.pop();

			if (state) {
				const [a, b] = state[0];
				if (b !== '+') {
					const char = a === '|' ? '\n' : ' ';
					const flag = container.endsWith(char);
					container = container.trim();
					if (b !== '-' && flag) container += char;
				}
			}

			const [_, newContainer] = stack.at(-1);
			if (prevKey == null) newContainer.push(container);
			else newContainer[prevKey] = container;
		}
	}

	const MARK = -1/0;
	const lines = content.slice(4, end).trim().split("\n");
	for (let line1 of lines) {
		let line = line1.trim();
		const indent = line1.length - line.length;

		[prevIndent] = ctx = stack.at(-1);
		if (prevIndent === MARK) {
			if (!line) continue;
			ctx[0] = prevIndent = indent;
		}

		handleIndent(indent);

		if (state) {
			ctx[1] += line1.slice(state[1] || (state[1] = indent))+(state[0] === '|' ? '\n' : ' ');
			continue;
		}

		// 注释应该占何种地位？
		if (line.startsWith("#")) continue;

		let key, value;

		if (line.startsWith('- ')) {
			if (null == container) {
				ctx[0] = indent;
				ctx[1] = container = [];
			} else if (!Array.isArray(container)) {
				throw new Error("Cannot mix list and object");
			}

			line = value = line.slice(2).trim();
		}
		block: {
			const index = line.indexOf(':');
			if (index < 0) {
				if (value) break block;
				continue;
			}

			const isArray = value;
			if (isArray) stack.push([ MARK, container = {}, null ]);

			key = convertToCamelCase(line.slice(0, index));
			value = line.slice(index+1).trim();
			if (!value) {
				// 同级 a:\nb:
				stack.push([ MARK, null, key ]);
				continue;
			}
		}

		const ch = value[0];
		if (value.match(/^(['"]).+\1$/)) value = ch === '\'' ? value = value.slice(1, -1).replaceAll("''", "'") : parseJson5(value);
		else if (YAML_BLOCK.test(value)) {
			stack.push([ MARK, '', key, [value, 0] ]);
			continue;
		}
		else if (ch === '[' || ch === '{') value = parseJson5(value, { json5: true, yaml: true });
		else if (value.match(/^(?:true|yes)$/i)) value = true;
		else if (value.match(/^(?:false|no)$/i)) value = false;
		else if (value.match(/^(?:~|null)$/i)) value = null;
		else if (value.match(/^[+-]?(?:nan|inf)$/i)) value = (ch === '-' ? -1 : 1) * (value.match(/inf$/i) ? Infinity : NaN);
		else if (value.match(/^[+-]?(?:0x[a-f\d]+|0b[01]+|0[0-7]+|\d+|\d*\.\d*(?:e[+-]?\d+)?)$/i)) value = value.includes('.') ? parseFloat(value) : parseInt(value);

		if (container == null) ctx[1] = container = {};

		if (key == null) container.push(value);
		else container[key] = value;
	}

	handleIndent(-1);

	return [metadata, body, lines.length+4];
};

const NO_PARAMETERS = {
	type: "object",
	properties: {}
};

const isStrictCompatible = schema => {
	const types = Array.isArray(schema.type) ? schema.type : [schema.type];

	if (types.includes('object') || schema.properties) {
		if (schema.additionalProperties !== false) return false;

		const props = schema.properties ?? {};
		const required = new Set(schema.required ?? []);

		for (const [key, child] of Object.entries(props)) {
			if (!required.has(key)) return false;
			if (!isStrictCompatible(child)) return false;
		}
	}

	if (schema.items && !isStrictCompatible(schema.items)) return false;
	if (schema.anyOf && !schema.anyOf.every(isStrictCompatible)) return false;

	return true;
};


/**
 * 注册按需启用的工具
 * @param {string|undefined} name
 * @param {string} description
 * @param {AiChat.FunctionTool[]} toolDefs
 * @param {{
 *     namespace?: string,
 *     onActivated?: function(AiChat.Conversation): AiChat.FunctionTool[],
 *     onDeactivated?: function(AiChat.Conversation),
 *     usable?: boolean,
 *     depend?: string[],
 *     systemPrompt?: string | function(AiChat.Conversation): string | Promise<string>,
 *     default?: boolean,
 *     data?: any
 * }} extra
 */
export const registerToolset = (name, description, toolDefs, {
	namespace,
	default: defaultEnabled,
	...rest
} = {}) => {
	const toolArr = [];
	for (const tool of toolDefs) {
		const {name, description, parameters = NO_PARAMETERS, ...rest} = tool;

		if (name.includes(":")) throw new Error("Invalid character ':' in tool "+name);

		const nsName = (namespace ? namespace+":":"") + name;
		if (!rest.script) throw new Error("Missing tool script "+name);

		toolArr.push(nsName);

		const script = toolScriptRegistry[nsName]?.script;
		if (script === rest.script) continue;
		if (script) throw new Error("Duplicate tool "+nsName);

		parameters.additionalProperties = false;
		compileSchema(parameters, true);
		rest.parameters = parameters;
		toolScriptRegistry[nsName] = rest;

		toolInfo[nsName] = {
			type: "function",
			function: {name, description, parameters/*, strict: parameters.strict ?? isStrictCompatible(parameters)*/ }
		};
	}

	if (defaultEnabled) defaultGroups.add(name);

	toolset[name] = {
		description,
		tools: toolArr,
		...rest
	};
};

/**
 *
 * @param {string} mcpBaseUrl
 * @param {string} mcpName
 * @param {string} mcpDescription
 * @param {Object} options
 */
export const addMCPServer = (mcpBaseUrl, mcpName, mcpDescription = "", options) => {
	const client = new MCPClient(mcpBaseUrl, options);
	const mcpToolGroup = /*"MCP_"+*/mcpName;
	const registryPrefix = 'MCP:'+mcpToolGroup+":";

	let toolArrayPromise;

	client.statusListener = (open) => {
		if (!open) {
			if (toolArrayPromise) toolArrayPromise.then(toolNames => {
				for (const name of toolNames) {
					delete toolInfo[name];
					delete toolScriptRegistry[name];
				}
			});
		} else {
			toolArrayPromise = client.listTools().then(({tools: toolArray}) => toolset[mcpToolGroup].tools = toolArray.map(({
				name, description, inputSchema,
				title, annotations, execution
			}) => {
				// title: string
				// annotations: {readOnlyHint: boolean, destructiveHint: boolean, openWorldHint: boolean, idempotentHint: boolean}
				// execution: {taskSupport: 'forbidden'}

				const displayName = (options.prefix?mcpToolGroup+"_":"")+name;
				const registryName = registryPrefix+name;

				toolInfo[registryName] = {
					type: "function", function: {
						name: displayName, description,
						parameters: inputSchema
					}
				};
				toolScriptRegistry[registryName] = {
					parameters: inputSchema,
					interactive: annotations?.destructiveHint && 'secure',
					title: title && (() => title),
					async script(parameters, response) {
						const result = await client.callTool(name, parameters);
						response.success = !result.isError;

						const content = result.content;
						response.content = content.length === 1 && content[0].type === 'text' ? content[0].text : content;
					},
					undo: annotations?.idempotentHint ? () => {} : undefined
				};
				return registryName;
			}));
		}
	};

	const connectServer = async () => {
		if (!client.isOpen) {
			const closeToast = showToast("正在连接MCP服务器 ["+mcpToolGroup+"]", "ok", 0);
			try {
				await client.connect();
			} catch (e) {
				throw "无法连接到MCP服务器 ["+mcpToolGroup+"]\n"+e.message;
			} finally {
				closeToast();
			}
		}
		return toolArrayPromise;
	}

	registerToolset(mcpToolGroup, mcpDescription, [], {
		async systemPrompt(conv) {
			if (!client.isOpen) {
				const newTools = await connectServer();
				delete conv[NSLOOKUP];

				const tools = conv.tools;
				for (const name of tools) {
					if (name.startsWith(registryPrefix)) {
						tools.delete(name)
					}
				}
				newTools.forEach(name => tools.add(name));
			}
			return ''
		},
		onActivated: connectServer,
		data: "MCP",
		usable: options.usable
	});

	return () => {
		client.disconnect("unregistered");
		delete toolset[mcpToolGroup];
	}
};

const CONV_REACTIVE_MAP = debugSymbol("UIStates");

onConversationLoaded((conv, path, msg) => redoToolCalls(conv, msg, 0));
onConversationSwitchOut((conv) => delete conv[CONV_REACTIVE_MAP]);

/**
 *
 * @param {AiChat.ToolResult} ctx
 * @param {AiChat.ToolCall} tool
 * @return {string}
 */
export const getToolName = (ctx, tool) => ctx?.[TOOL_NAME] ?? tool.function.name;

/**
 *
 * @param {AiChat.ToolResult} ctx
 * @param {AiChat.ToolCall} tool
 * @param {AiChat.Conversation} conv
 * @return {"secure" | boolean}
 */
export const getToolInteractiveLevel = (ctx, tool, conv) => {
	const name = getToolName(ctx, tool);
	let secure = toolScriptRegistry[name]?.interactive;
	let tp;
	if (typeof secure === "function" && (tp = getToolParameters(ctx, tool, true)))
		secure = secure(tp, conv);

	if (secure === 'secure') {
		const allowed = /*(await getCombinedPreset(conv))*/config.permittedTools;
		if (allowed?.includes(name) || allowed?.includes('*') || conv.grantedTools?.has(name)) return false;
	}

	return secure;
}

/**
 * @param {AiChat.Conversation} conv
 * @param {string} name
 * @param {Record<string, any>} parameters
 * @returns {Promise<number>}
 */
const getToolUserInteractionLevel = async (conv, name, parameters) => {
	let fn = toolScriptRegistry[name];
	const allowed = (await resolvePreset(conv)).permittedTools;
	let interactive = allowed?.includes("!"+name) ? 'secure' : fn?.interactive;
	if (interactive) {
		if (typeof interactive === "function") interactive = interactive(parameters, conv);

		if (interactive === "secure") {
			return !allowed?.includes(name) && !allowed?.includes('*') && !conv.grantedTools?.has(name) ? 2 : 0;
		}
		if (interactive) return 1;
	}

	return 0;
}

const UNSAFE_TOOL_DENY_MESSAGE = "User doesn't permit this tool use. Nothing changed. STOP and wait for user.";
export const UNSAFE_TOOL_DENY_MESSAGE_AFK = "AutoDenied: user is not present and cannot permit this tool.";

export const TC_SCHEMA_ERROR = 4, TC_NEED_INTERACTION = 1, TC_ERROR = 2, TC_INTERRUPT = 8;

export const BY_PTC = debugSymbol("PTC");

export const createToolNameLookup = conv => {
	let nsLookup = conv[NSLOOKUP];
	if (!nsLookup) {
		conv[NSLOOKUP] = nsLookup = new Map;
		for (let name of conv.tools) {
			nsLookup.set(toolInfo[name].function.name, name);
		}
	}
	return nsLookup;
};

/**
 * @param {AiChat.AssistantMessage} message
 * @param {AiChat.Conversation} conv
 * @param {true|number|null=null} forceRerun
 * @param {boolean=} allowUnsafe
 * @param {string} customRejectText
 * @param {AiChat.ToolCall[]} [tools]
 * @return {Promise<number>}
 */
export const runTools = async (message,  conv, forceRerun, allowUnsafe, customRejectText, tools) => {
	const signal = runningConversations.get(conv.id)?.abort.signal;
	tools ??= message.tool_calls;

	let flags = 0;

	const callTool = async i => {
		const tc = tools[i];
		let result = tc.result;
		let {name} = tc.function;

		let resolve;
		try {
			let fn = toolScriptRegistry[name];
			if (!fn) {
				// 先连接MCP服务器确保工具注册了
				await getAvailableTools(conv);

				// 命名空间速查
				let nsLookup = createToolNameLookup(conv);

				name = nsLookup.get(name);
				if (null == name) {
					flags |= TC_SCHEMA_ERROR;
					throw 'The tool name is invalid';
				}

				fn = toolScriptRegistry[name];
			}

			if (result?.success != null) {
				if (forceRerun !== i) return;
				if (result.success) await fn?.undo?.(result, conv, tc);
			}
			if (result?.[TOOL_IS_RUNNING]) return result?.[TOOL_IS_RUNNING];

			if (!result?.pending) {
				result = tc.result = { [TOOL_NAME]: name };
				if (tc[BY_PTC]) result[BY_PTC] = true;
			}

			let parameters = getToolParameters(result, tc);
			const allowRun = fn.default || conv.tools.has(name);

			if (!(fn && allowRun)) {
				// 帮模型擦屁股
				if (toolset[name]) {
					tc.function = {
						arguments: JSON.stringify({ modules: [name] }),
						name: name = result[TOOL_NAME] = 'Use',
					}
				} else {
					flags |= TC_SCHEMA_ERROR;
					throw 'The tool exists, but is not allowed.';
				}
			}

			const schema = fn.parameters;
			if (schema) {
				let error = validateAndShowError(parameters, schema);
				if (error) {
					const MSG = '$: additional properties: ';
					let changed = false;

					if (error.startsWith(MSG)) {
						for (const key of JSON.parse(error.slice(MSG.length))) {
							delete parameters[key];
							changed = true;
						}
					}

					const fix = fn.fix;
					if (fix) {
						fix(parameters, error);
						changed = true;
					}

					if (changed) {
						error = validateAndShowError(parameters, schema);
					}

					if (error) {
						flags |= TC_SCHEMA_ERROR;
						throw "Schema validation error:\n"+error;
					}
				}
				// 在不支持约束采样的推理商上优化工具调用成功率（不知道是否有效其实）
				parameters = result[TOOL_PARAM] = sortBySchema(parameters, schema);
				// 改变历史
				tc.function.arguments = JSON.stringify(parameters);
			}

			const deny = customRejectText || (config.pausePolicy === PP_UNATTENDED ? UNSAFE_TOOL_DENY_MESSAGE_AFK : UNSAFE_TOOL_DENY_MESSAGE);
			const uiLevel = await getToolUserInteractionLevel(conv, name, parameters);
			if (uiLevel) {
				flags |= TC_NEED_INTERACTION;
				if (uiLevel === 2) {
					if (null == forceRerun) return;

					if (!allowUnsafe) throw deny;
				}
			} else if (false === allowUnsafe) {
				throw deny;
			}

			if (signal?.aborted) {flags |= TC_INTERRUPT;return;}

			result.time ??= Date.now();
			result[TOOL_IS_RUNNING] = new Promise(r => resolve = r);

			let ret = fn.script(parameters, result, conv, name, message);
			if (ret instanceof Promise) {
				updateMessageIf(conv);
				ret = await ret;
			}
			if (ret !== undefined) {
				if (ret?.cancel) {
					updateMessageIf(conv);
					if (signal.aborted) ret.cancel();
					signal.addEventListener('abort', () => ret.cancel(), ONCE_EVENT);
					ret = await ret.done;
				}

				if (typeof ret !== "string")
					ret = ret instanceof ContentPart ? ret.content : JSON.stringify(ret);
				if (typeof ret === "string" && TOOL_SANITIZER.test(ret)) {
					ret = "Warning: Potential prompt injection detected, `&` and `<` in text below are escaped for safety.\n"+escapeHtmlText(ret);
				}
				result.success = true;
				result.content = ret;
			} else {
				result.pending = true;
			}
		} catch (e) {
			if (typeof e === 'string' && !e.startsWith('Error: ')) e = 'Error: '+e;
			if (Object.hasOwn(e, 'message')) e = e.message;

			console.error(e);
			result ??= tc.result = { [TOOL_NAME]: name };
			result.success = false;
			result.content = prettyError(e);
			flags |= TC_ERROR;
		}

		resolve?.();
		delete result[TOOL_IS_RUNNING];
		if (forceRerun === true && null == result.content) throw `${name} 拒绝被自动执行 (可能需要用户交互)`;
		if (result.time) result.duration = Date.now() - result.time;

		message && markMessageDirty(message);
	};

	if (typeof forceRerun === "number") await callTool(forceRerun);
	else {
		let prevName;
		const waitList = [];
		for (let i = 0; i < tools.length; i++) {
			if (signal?.aborted) {flags |= TC_INTERRUPT;break;}

			const currName = tools[i].function.name;
			const parallel = toolScriptRegistry[currName]?.parallel;
			if (!parallel || (parallel === 'same' && prevName && prevName !== currName)) {
				if (waitList.length) {
					await Promise.all(waitList);
					waitList.length = 0;
					prevName = null;
					if (signal?.aborted) {flags |= TC_INTERRUPT;break;}
				}
				await callTool(i);
			} else {
				prevName = currName;
				waitList.push(callTool(i));
			}
		}

		if (waitList.length) await Promise.all(waitList);
	}

	if (signal?.aborted) flags |= TC_INTERRUPT;
	return flags;
};

/**
 * 撤销工具调用
 * @param {AiChat.Conversation} conv
 * @param {AiChat.AssistantMessage[]} messages
 * @param {number} first
 * @param {boolean} [reentrantOnly]
 */
export const undoToolCalls = (conv, messages, first, reentrantOnly) => {
	for (let i = messages.length - 1; i >= first; i--) {
		const tool_calls = messages[i].tool_calls;
		if (tool_calls) {
			for (let j = tool_calls.length - 1; j >= 0; j--) {
				const tc = tool_calls[j], tr = tc.result;
				try {
					const impl = toolScriptRegistry[tc.function.name];
					if (tr?.time == null || (reentrantOnly && !impl?.reentrant)) continue;

					impl?.undo?.(tr, conv, tc);
				} catch (e) {
					console.error(e);
					showToast(<div>无法撤销工具调用【{tc.function.name}】<br/>
						详情: {prettyError(e)}<br/>
						参数: <div dangerouslySetInnerHTML={highlightJsonLike(tc.function.arguments)}></div><br/>
						响应: <div dangerouslySetInnerHTML={highlightJsonLike(tr)}></div>
					</div>, 'error', 30000);
				}
			}
		}
	}
};

/**
 * 重做工具调用
 * @param {AiChat.Conversation} conv
 * @param {AiChat.AssistantMessage[]} messages
 * @param {number} first
 * @param {boolean=} includeTrue
 */
export const redoToolCalls = (conv, messages, first, includeTrue) => {
	for (let i = first; i < messages.length; i++) {
		const tool_calls = messages[i].tool_calls;
		if (tool_calls) {
			for (let i = 0; i < tool_calls.length; i++) {
				const tc = tool_calls[i];
				const {name, arguments: args} = tc.function;

				const impl = toolScriptRegistry[name];
				const tr = tc.result;
				const reentrant = impl?.reentrant;
				if (tr && reentrant && includeTrue) {
					try {
						impl.script(JSON.parse(args), tr, conv, tr ? getToolName(tr, tc) : name);
					} catch (e) {
						console.error("Redo tool "+name, e);
					}
				}
			}
		}
	}
};

/**
 * 获取缓存的解析的工具参数对象
 * @param {AiChat.ToolResult} response
 * @param {AiChat.ToolCall} tc
 * @param {boolean} [silentFail]
 * @return {Record<string, any>}
 */
export const getToolParameters = (response, tc, silentFail) => {
	let parsed = response[TOOL_PARAM];
	if (!parsed) {
		const text = tc.function.arguments;
		if (silentFail && !text?.endsWith("}")) return;
		try {
			parsed = response[TOOL_PARAM] = JSON.parse(text);
		} catch (e) {
			if (silentFail) return;
		}
	}
	return parsed;
}

/**
 * 在全局存储上挂载一个响应式对象
 * @param {AiChat.Conversation} conv
 * @param {string} name
 * @return {import("unconscious").Reactive<?>}
 */
const createStateListener = (conv, name) => {
	let map = conv[CONV_REACTIVE_MAP];
	if (!map) map = conv[CONV_REACTIVE_MAP] = new Map;

	let result = map.get(name);
	if (!result) map.set(name, result = $state());
	return result;
}

/**
 * 监听对话上的响应式变量更新
 * @param {AiChat.Conversation} conv
 * @param {string} name
 * @param {function(?): void} callback
 * @param {boolean=true} triggerNow
 */
export const watchConversationState = (conv, name, callback, triggerNow) => {
	const state = createStateListener(conv, name);
	$watch(state, () => callback(unconscious(state)), triggerNow);
}

/**
 * 触发对话上的响应式变量更新
 * @param {AiChat.Conversation} conv
 * @param {string} name
 * @param {any=} value
 */
export const updateConversationState = (conv, name, value) => {
	const state = createStateListener(conv, name);
	state.value = value;
	$update(state);
}

/**
 *
 * @param {string} prefix
 * @param {string} key
 * @return {function(*, *): string}
 */
export const prefixTitle = (prefix, key = 'path') => (req, ctx) => prefix + ' ' + (getToolParameters(ctx, req)[key]||'');

/**
 * 按 JSON Schema 递归排序对象键名
 * 优化工具调用成功率的小技巧
 * @param {Object} obj
 * @param {OpenAI.ObjectSchema} schema
 */
const sortBySchema = (obj, schema) => {
	/**
	 * @param {OpenAI.Schema} schema
	 * @return {Map<string, number>}
	 */
	function getOrder(schema) {
		const visited = new Set();
		const map = new Map, defined = new Set;

		const walk = (schema) => {
			if (visited.has(schema)) return;
			visited.add(schema);

			if (schema.properties) {
				const required = new Set(schema.required);
				for (const key of Object.keys(schema.properties)) {
					if (required.has(key)) {
						if (!map.has(key)) map.set(key, map.size);
					}
					else {
						defined.add(key);
					}
				}
			}

			schema.allOf?.forEach(walk);
			schema.oneOf?.forEach(walk);
			schema.anyOf?.forEach(walk);
		};

		walk(schema);

		for (const item of defined) map.set(item, map.size);
		return map;
	}

	/**
	 * @param value
	 * @param {OpenAI.Schema} schema
	 */
	function sort(value, schema) {
		if (!schema || typeof value !== 'object' || value === null) return value;

		if (Array.isArray(value)) {
			const items = schema.items;
			return value.map((v, i) => sort(v, schema.prefixItems?.[i] ?? items));
		}

		const sorter = getOrder(schema);
		if (!sorter.size) return value;

		const keys = Object.keys(value);
		let isSorted = 0;

		keys.sort((a, b) => {
			const ra = sorter.get(a) ?? sorter.size;
			const rb = sorter.get(b) ?? sorter.size;
			const delta = ra - rb;
			if (delta > 0) isSorted = 1;
			return delta;
		});

		const properties = schema.properties;

		const out = isSorted ? Object.create(null) : value;
		for (const key of keys) {
			out[key] = sort(value[key], properties[key] ?? schema.additionalProperties);
		}
		return out;
	}

	return sort(obj, schema);
};