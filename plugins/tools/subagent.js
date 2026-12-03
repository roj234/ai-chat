import {
	getAvailableTools,
	getToolParameters,
	parseFrontmatter,
	prefixTitle,
	registerToolset,
	toolScriptRegistry,
} from "/src/toolset.js";
import {getMessages, markMessageDirty, updateConversation} from "/src/database.js";
import {agentLoop} from "/src/api-request.js";
import {$asyncState, $cleanup, $state, $update, $watch, debugSymbol, unconscious} from "unconscious";
import {
	config,
	EVENT_BUS,
	findConversation,
	LOCKED,
	messages,
	PP_UNATTENDED,
	runningConversations,
	selectedConversation,
	switchToConversation,
	updateMessageUI
} from "/src/states.js";
import {fileAccess, getSkillCache, JS_HOST_MODULES, RunJS} from "../agent/index.js";
import {compileSchema, deepEntries, validateAndShowError} from "unconscious/common/json-schema-utils.js";
import "./subagent.css";
import {cloneNamed, prettyError} from "/src/utils/utils.js";
import {injectMessages} from "/src/inject-message.js";
import {GLOBAL_SETTINGS} from "/src/settings.js";
import {createAsyncQueue, FSE_NotAllowed, FSE_NotFound, stringCompare, throwDOMException} from "/common/pure-utils.js";
import schema from "./subagent_schema.json";
import {markCombinedPresetDirty} from "/src/presets.js";
import {TemplateFormatter} from "/common/template-formatter.js";
import {parseJson5} from "@roj234/stream-json";
import {lockConversation, unlockConversation} from "/src/conversation-lock.js";
import {Wait} from "../gm_kit/Wait.js";
import {AGENT_MESSAGE_ROLE} from "./subagent-role.js";
import {showToast} from "/src/components/Layer.js";

compileSchema(schema);

const readFile = fileAccess("read");
const statFile = fileAccess("stat");
const glob = fileAccess("list");
const appendFile = fileAccess("append");

const INIT_AGENT_SYM = debugSymbol("InitAgent");
const EVAL_AGENT_SYM = debugSymbol("EvaluateAgent");
const CONVERSATION_CACHE = debugSymbol("CONVERSATION_CACHE");
const FS_KEYS = ["fs_type", "fs_base", "fs_server", "fs_builtin"];
const TERMINATED_MESSAGE = '任务中止';

const findAgent = response => response[CONVERSATION_CACHE] || (response[CONVERSATION_CACHE] = findConversation(response.agentId));

const nestDepth = async (conv) => {
	let depth = 1;
	let owner = conv.meta?.owner;
	while (owner != null) {
		conv = findConversation(owner);
		owner = conv.meta?.owner;
		depth++;
	}
	return depth;
}

/**
 * @param {AiChat.Conversation} conv
 * @param {number} target
 * @return {Promise<boolean>}
 */
const isOwned = async (conv, target) => {
	while (1) {
		const owner = conv.meta?.owner;
		if (owner == null) return false;
		if (owner === target) return true;
		conv = findConversation(owner);
	}
};

const findOwnAgent = async (par, conv) => {
	const agent = findAgent(par);
	if (!agent) throw 'Agent not exist';
	if (!await isOwned(agent, conv.id)) throw `Agent(${agent.id}) is not owned by current session(${conv.id})`;
	return agent;
};

/**
 * 会瞬移的乌龟 (Brent 查环，少调用几次 findConversation，它是 O(n) 的)
 * 也许之后搞个哈希表
 * @param {AiChat.Conversation} start
 * @return {Promise<boolean>}
 */
const hasLoop = async (start) => {
	let tortoise = start;
	let hare = findConversation(start.meta?.owner);
	if (!hare) return false;

	let power = 1, lam = 1;

	while(1) {
		if (hare === start) return true;
		if (tortoise === hare) return false;
		if (power === lam) {
			tortoise = hare;
			power <<= 1;
			lam = 0;
		}

		hare = findConversation(hare.meta?.owner);
		if (!hare) return false;

		lam++;
	}
}

const noInherit = new Set([
	'CreateAgent',
	'ResumeAgent',
	'TerminateAgent'
])

/**
 *
 * @param {Object} par
 * @param {AiChat.ToolResponse} response
 * @param {AiChat.Conversation} conv
 * @param {string[]} tools
 * @returns {Promise<AiChat.Conversation>}
 */
async function createSubagent(par, response, conv, tools) {
	if (await nestDepth(conv) > config.subagentDepth) throw "Agent recursion limit reached: "+config.subagentDepth;

	/**
	 * @type {AiChat.Conversation}
	 */
	const agent = {
		title: par.label || '无标题',
		time: Date.now(),
		// 有些工具比如Wait判断它是否存在从而进入假设无UI的无头模式
		meta: { owner: conv.id },
		// 覆盖系统配置
		overrides: {
			maxToolTurns: 200,
			permittedTools: ['*'],
			pausePolicy: PP_UNATTENDED,
			sound: false
		},
		tools: new Set(),
		activatedModules: new Set()
	};
	const messages = [{
		role: 'user',
		time: Date.now(),
		content: par.firstMessage
	}];

	const source = conv.overrides;
	if (source) Object.assign(agent.overrides, source);
	const presets = conv.presets;
	if (presets) agent.presets = presets;

	let hasFileSystem;
	let systemPrompt = '';
	let _skills;
	let disableTools;

	const promptType = par.promptType;
	let promptValue = par.prompt;
	if (promptType === "text") {
		systemPrompt = promptValue;
	} else {
		if (promptType === "name") {
			const indexed = (await initAgentCache(conv)).index[promptValue];
			if (indexed) promptValue = indexed;
			else throw "Named agent "+promptValue+" not found";
		}

		let [info, content] = parseFrontmatter(await readFile({
			path: promptValue,
			noTruncate: true
		}, response, conv));

		const tpl = Object.create(null);
		const argv = par.argv;
		if (Array.isArray(argv)) {
			for (let i = 0; i < argv.length; i++) {
				tpl["argv"+i] = argv[i];
			}
		}

		for (let [val, own, key] of deepEntries(info)) {
			if (typeof val === 'string') {
				const pos = val.indexOf('{{');
				if (pos >= 0) {
					let s = TemplateFormatter.format(val, tpl);
					if (pos === 0 && /^\{\{\s*argv\d+\s*(?:\|.*)?}}$/.test(val)) {
						try {
							s = parseJson5(s);
						} catch {}
					}
					own[key] = s;
				}
			}
		}

		let {
			tools: tools1, model = 'inherit',
			disableTools: dt,
			maxToolTurns, maxTurns,
			redirect, mounts, skills,
			mcpServers,
			kind = 'basic',
			acl, ignore,
			messages: prefixMessages
		} = info;

		const error = validateAndShowError(info, schema.$defs.AgentDefinition);
		if (error) throw "Agent definition format error:\n"+error;

		if (dt) {
			if (typeof dt === 'string') dt = dt.split(" ");
			disableTools = dt;
		}

		if (prefixMessages) messages.unshift(...prefixMessages);

		if (model !== 'inherit') agent.presets = model;

		if (mounts) {
			const {'/': root, '...': rest, ...m} = mounts;
			if (root) Object.assign(agent, cloneNamed(root, FS_KEYS));

			const mnt = agent.mnt = {};
			for (const key in m) {
				mnt[key] = cloneNamed(m[key], FS_KEYS);
			}

			if (!rest) hasFileSystem = true;
		}

		if (acl) (agent.fs_ACL ??= {}).acl = acl;
		if (ignore) (agent.fs_ACL ??= {}).ignore = ignore;

		// Array
		if (mcpServers) {
			const newModules = [];
			for (const key of mcpServers) {
				if (typeof key === "string")
					newModules.push(key);
				else {
					//addMCPServer()
					throw "Sorry add MCP servers on the fly is not supported yet";
				}
			}

			await toolScriptRegistry['Use'].script({ modules: newModules }, {}, agent);
		}

		if (tools1) {
			if (typeof tools1 === 'string') tools1 = tools1.split(" ");
			tools = tools1;
		}

		if (maxToolTurns) {
			agent.overrides.maxToolTurns = parseInt(maxToolTurns);
		}

		if (maxTurns) {
			agent.sa_maxTurns = parseInt(maxTurns);
		}

		if (redirect) {
			agent.sa_redirect = redirect;
			if (redirect.target === "script") {
				await readFile({path: redirect.path}, response, conv);
			}

			let id = redirect.id;
			if (null != id) {
				if (0 === id) redirect.id = conv.id;
				else if (id !== conv.id) {
					const ping = findConversation(id);
					if (!ping) throw `Redirect target(${id}) not exist`;
					if (!await isOwned(ping, conv.id)) throw `Redirect target(${id}) is not owned by current session(${conv.id})`;
				}
			}
		}

		if (kind !== 'basic') {
			const promises = await EVENT_BUS.post(["createAgent", kind], agent, messages, info);
			if (!promises?.length) throw "Unknown kind "+kind;
		}

		_skills = skills;
		systemPrompt = content;
	}

	agent.sa_notify = 0;
	if (!hasFileSystem) {
		// 复制文件系统
		if (!agent.fs_type) Object.assign(agent, cloneNamed(conv, FS_KEYS));
		const mnt = conv.mnt;
		if (mnt) {
			const mnt2 = agent.mnt ?? (agent.mnt = {});
			for (const key in mnt) {
				if (!mnt2[key])
					mnt2[key] = cloneNamed(mnt[key], FS_KEYS);
			}
		}
	}

	if (_skills) {
		const index = agent.mnt?.["skills"] && (await getSkillCache(agent)).index;
		if (typeof _skills === 'string') _skills = _skills.split(" ");

		const includes = (await Promise.all(_skills.map(path => readFile({
			path: index?.[path]?.[0] ?? path,
			noTruncate: true
		}, response, agent).then(text => `# Document ${path}\n\n`+text)))).join('\n\n');

		systemPrompt += "\n\n"+includes;
	}

	const fsACL = agent.fs_ACL;
	if (fsACL) {
		const NotExistSafe = e => {
			if (e.name === FSE_NotFound) throw  e;
		};
		if (fsACL.acl) await statFile({ path: '/' }, response, agent).catch(NotExistSafe);
		if (fsACL.ignore) await statFile({ path: fsACL.ignore }, response, agent).catch(NotExistSafe);
	}

	// 有些太耦合了。不过都是内置插件，大概也无所谓，但是以后肯定要改
	const modules1 = agent.activatedModules;
	const exist = modules1.has("Files");
	modules1.add("Files");
	const [tools_, toolsetPrompt] = await getAvailableTools(agent);
	if (!exist) modules1.delete("Files");

	const isInheritedTools = tools === conv.tools;
	agent.tools.clear();
	for (let t of tools) {
		const reg = toolScriptRegistry[t = t.trim()];
		if (!reg) {
			if (t.startsWith("MCP:")) {
				await toolScriptRegistry['Use'].script({ modules: [t.slice(4)] }, {}, agent);
				continue;
			}

			throw "Tool "+JSON.stringify(t)+" not found";
		}

		if (disableTools?.includes(t)) continue;
		if (isInheritedTools && noInherit.has(t)) continue;
		if (reg.requireUI) {
			if (isInheritedTools) continue;
			throw "Tool "+JSON.stringify(t)+" requires UI access";
		}

		agent.tools.add(t);
	}

	if (agent.tools.has(NotifyAgent.name)) {
		systemPrompt += `\nOwner's agentId: 0`;
	}

	agent.overrides.systemPrompt = (systemPrompt+'\n\n'+toolsetPrompt).trim();

	markCombinedPresetDirty(agent);

	await updateConversation(agent, messages);

	response.agentId = agent.id;
	response.time = Date.now();
	return response[CONVERSATION_CACHE] = agent;
}
const createSubagentWrapper = async (ctx, par, conv) => {
	let promise = ctx[INIT_AGENT_SYM];
	if (promise) return promise;

	if (!ctx.agentId) {
		const promise = ctx[INIT_AGENT_SYM] = createSubagent(par, ctx, conv, par.tools || conv.tools);
		promise.finally(() => delete ctx[INIT_AGENT_SYM]);
		return promise;
	}
};

/**
 * @param {AiChat.SubagentConversation} agent
 * @return {Promise<{id: number, error: boolean, content: string}|{id: number, error: boolean, content: string | OpenAI.ContentPart[]}>}
 */
const subagentLoop = async agent => {
	const messages = await getMessages(agent);
	if (agent.sa_terminated) return { id: -1, error: true, content: TERMINATED_MESSAGE };

	let lastMessage = messages.at(-1);
	let finishReason = lastMessage.finish_reason;
	let loop_finish_reason;

	let locked;
	try {
		while (loop_finish_reason !== false && (lastMessage.role !== 'assistant' || finishReason === 'tool_calls')) {
			const saMaxTurns = agent.sa_maxTurns;
			if (saMaxTurns != null && messages.length >= saMaxTurns) {
				return {
					id: Infinity,
					error: true,
					content: `Max turn reached (${saMaxTurns}).`
				}
			}

			if (agent[LOCKED] === "DELETED") {
				return {
					id: Infinity,
					error: true,
					content: "Session was deleted."
				}
			}

			if (!locked) {
				locked = true;
				lockConversation(agent.id);
				$update(updateMessageUI);
			}

			loop_finish_reason = await agentLoop(agent, messages);
			lastMessage = messages.at(-1);
			finishReason = lastMessage.finish_reason;
		}

		if (loop_finish_reason === false) {
			finishReason = lastMessage.finish_reason = 'interrupt';
			markMessageDirty(lastMessage);
		}
	} finally {
		if (locked) unlockConversation(agent.id);
	}

	await updateConversation(agent, messages);

	const error = finishReason !== 'stop';
	let id = lastMessage.id;

	let content;
	if (error) {
		content = lastMessage.error;
		if (!content) {
			content = "Unknown error";
			if (finishReason === 'interrupt') content = "Interrupted by user";
			if (finishReason === 'length') content = "Token budget reached";
		} else if (content === TERMINATED_MESSAGE) {
			id = -1;
		}
	} else {
		content = lastMessage.content;
	}

	return {
		id,
		error,
		content
	}
};

const RETRY_ERROR = "RetryError";

/**
 *
 * @param ctx
 * @return {Promise<{id: number, error: boolean, content: string}>}
 */
export const subagentLoopWrapper = ctx => {
	const agent = findAgent(ctx);
	let promise = agent[EVAL_AGENT_SYM];
	if (promise) return promise;
	promise = agent[EVAL_AGENT_SYM] = subagentLoop(agent);
	promise.then(resp => {
		const lastNotify = agent.sa_notify;
		if (lastNotify >= resp.id) return;
		agent.sa_notify = resp.id;

		const promises = [];

		const redir = agent.sa_redirect;

		let target;
		injectMessage: {
			if (redir) {
				const ping = (result) => injectMessages(findConversation(redir.id), {
					role: AGENT_MESSAGE_ROLE,
					time: Date.now(),
					from: agent.id,
					type: "ping",
					content: result,
				});

				switch (redir.target) {
					case "file": {
						let content = resp.content;
						if (resp.error) content = "Agent error:\n"+content;
						let p = appendFile({ path: redir.path, content }, {}, agent);
						promises.push(p.then(() => ping(resp.error ? content : "")));
					}
					break injectMessage;
					case "script": {
						const closeToast = showToast("正在执行脚本，请勿关闭页面");
						let p = RunJS.script({
							path: redir.path,
							env: {
								AGENT_ID: agent.id,
								AGENT_OWNER: agent.meta.owner,
								AGENT_ERROR: !!resp.error,
								AGENT_RESPONSE: resp.content
							},
							timeout: 60,
							persist: true,
							thread: agent.id+"-"+redir.path,
							raw: true
						}, {}, findConversation(agent.meta.owner));

						promises.push(p.then(({log}) => log && ping(log), e => {
							if (e?.name !== RETRY_ERROR) return ping(e.log+"\n\nScript error:\n"+prettyError(e));

							return injectMessages(agent, {
								role: 'user',
								label: "错误重试",
								time: Date.now(),
								content: prettyError(e.message),
							}).then(() => subagentLoopWrapper(ctx))
						}).finally(closeToast));
					}
					break injectMessage;
					case "agent": target = findConversation(redir.id); break;
				}
			} else {
				target = findConversation(agent.meta.owner);
			}

			promises.push(injectMessages(target, {
				role: AGENT_MESSAGE_ROLE,
				time: Date.now(),
				from: agent.id,
				type: resp.error ? 'error' : 'done',
				content: resp.content,
			}));
		}

		promises.push(updateConversation(agent));
		return Promise.all(promises);
	});
	promise.finally(() => { delete agent[EVAL_AGENT_SYM]; });
	return promise;
};


/**
 * @type {AiChat.FunctionTool<*>}
 */
const CreateAgent = {
	name: 'CreateAgent',
	description: "Creates an agent to autonomously execute a task. The call returns immediately with agentId; You will receive message `<agent-message from=\"agentId\" type=\"error | done | reply | ping\">...</agent-message>` asynchronously.",
	interactive: "secure",
	parameters: {
		type: 'object',
		properties: {
			label: {
				type: "string",
				description: "A short, human-readable label identifying the agent (e.g. 'File Explorer')."
			},
			promptType: { enum: ["text", "file", "name"], },
			prompt: { type: "string", description: "raw text, file path or definition name based on the 'promptType'." },
			firstMessage: { type: 'string', },
			tools: {
				type: "array",
				description: "Inherit by default, emit to overwrite (whitelist)",
				items: { type: "string" },
			},
			argv: {
				type: "array",
				description: "omit unless specified",
				items: { type: "string" }
			},
		},
		required: ['label', 'promptType', 'prompt', 'firstMessage'],
	},
	async script(par, ctx, conv) {
		const agent = await createSubagentWrapper(ctx, par, conv);
		const loop = subagentLoopWrapper(ctx);
		return "Agent id="+ctx.agentId+" started";
	},
	title(req, ctx) {
		const par = getToolParameters(ctx, req);
		return "子智能体 ["+par.label+"]";
	},
	keyFunc(keys, context) {
		const id = context.agentId;
		if (id) {
			keys.push(id);
			const conversation = findAgent(context);
			keys.push(conversation?.time);
			keys.push(context.content);
		}
	},
	renderer(ctx, has_successor, tc, message) {
		if (ctx.time == null || ctx.success === false) return;
		const par = getToolParameters(ctx, tc);

		const evaluate = async () => {
			$update(updateMessageUI);

			const conv = unconscious(selectedConversation);
			const msg = unconscious(messages);

			if (!ctx.agentId) {
				await createSubagentWrapper(ctx, par, conv);
				// fire and forgot
				markMessageDirty(message);
				updateConversation(conv, msg);
			}

			let loop = subagentLoopWrapper(ctx);

			ctx.success = true;
			ctx.content = "Agent id="+ctx.agentId+" started";

			markMessageDirty(message);
			$update(updateMessageUI);
		};

		// 尚未启动：没有 agentId 或 conversation 丢失
		// 前者应该不可能触发但保留
		const subagentConv = findAgent(ctx);
		if (!ctx.agentId || ((!ctx.success || !ctx.content) && !has_successor && !subagentConv)) {
			return <div className={`subagent-card`}>
				<button className="sa-btn paused" onClick={() => {
					delete ctx.agentId;
					delete ctx.content;
					evaluate();
				}}>🚀 启动
				</button>
				<span className="spacer"></span>
				{par.tools?.length > 0 && <span title={"工具:\n" + par.tools.join('\n')}>🛠 {par.tools.length}</span>}
				{par.responseSchemaPath && <span title={"结构化输出"}>📐</span>}
			</div>;
		}

		const trigger = $state();
		const updateStatus = () => $update(trigger);
		const status = $asyncState(async () => {
			if (runningConversations.has(ctx.agentId)) return [ 'running', '运行中' ];

			const conversation = findAgent(ctx);
			if (!conversation) return [ 'error', '已删除' ];

			subagentLoopWrapper(ctx);

			const lastMessage = (await getMessages(conversation)).at(-1);
			const finishReason = lastMessage.finish_reason;
			if (finishReason === 'tool_calls') return [ 'running', '运行中' ];
			if (finishReason !== 'stop') return [ 'error', '错误' ];
			return [ 'done', '已完成' ];
		}, trigger);

		const dom = <div className={`subagent-card`}>
			{<button className={() => `sa-btn ${status[0]}`} disabled={() => {
				const type = status[0];
				return type === 'running' || type === 'done' || type === 'error';
			}} onClick={evaluate}>{() => status[1]}</button>}
			<span className="spacer"></span>
			{par.tools?.length > 0 && <span title={"工具:\n" + par.tools.join('\n')}>🛠 {par.tools.length}</span>}
			{par.responseSchemaPath && <span title={"结构化输出"}>📐</span>}
			{subagentConv && <button className={"btn ghost"} onClick={() => {
				switchToConversation(subagentConv);
			}}>转到子智能体会话 #{ctx.agentId}</button>}
		</div>;

		// 代理 $cleanup
		$watch(updateMessageUI, updateStatus);
		$cleanup(dom, [updateMessageUI, updateStatus]);
		return dom;
	}
};

const doTerminate = async (conversation, running) => {
	conversation.sa_terminated = true;
	await injectMessages(conversation, {
		role: 'assistant',
		finish_reason: 'error',
		time: Date.now(),
		error: TERMINATED_MESSAGE
	});
	return `Terminated (from ${running ? 'running' : 'idle'}).`;
};

/**
 * @type {AiChat.FunctionTool<*>}
 */
const NotifyAgent = {
	name: 'NotifyAgent',
	description: "Send message to an agent.",
	parameters: {
		type: 'object',
		properties: {
			agentId: { type: 'integer' },
			message: { type: 'string' },
		},
		required: ['agentId', 'message'],
	},
	title(req, ctx) {
		const par = getToolParameters(ctx, req);
		return "向子智能体 #"+par.agentId+" 发送 "+par.message.slice(0, 50);
	},
	async script(par, resp, conv, toolName) {
		const isTerminate = toolName === TerminateAgent.name;
		const isResume = toolName === ResumeAgent.name;
		let id = par.agentId;

		const owner = conv.meta?.owner;
		let agent;
		if (id === 0 && toolName === 'NotifyAgent' && owner != null) {
			agent = findConversation(owner);
			par.agentId = id = owner;
		} else {
			agent = await findOwnAgent(par, conv);
		}

		if (agent[LOCKED]) throwDOMException('Agent is opened on another device, close must done by user. Message did not sent.', "ReadOnlyError");

		const state = runningConversations.get(id);
		if (!state) {
			const messages = await getMessages(agent);
			const lastMessage = messages.at(-1);

			const finishReason = lastMessage.finish_reason;
			if (finishReason !== 'stop' && finishReason !== 'tool_calls') {
				if (!isResume || lastMessage.error === TERMINATED_MESSAGE)
					return `Agent is dead (reason=${finishReason})`;
				messages.pop();
			} else {
				if (isResume) return "Agent is health, and is idle.";
			}

			if (id !== owner) subagentLoopWrapper(par);

			if (isTerminate) return doTerminate(agent, false);
			if (isResume) return "Agent resumed. (No needed to notify)";
		} else {
			if (isTerminate) {
				state.abort.abort(par.message);
				return doTerminate(agent, true);
			}
			if (isResume) return "Agent is health, and is running.";
		}

		const isDirectlyOwner = id !== owner && agent.meta.owner === conv.id;

		let label = `父代理 (${conv.id})`;
		let content = par.message;
		if (!content) throwDOMException("Message cannot be empty", FSE_NotAllowed);

		await injectMessages(agent, isDirectlyOwner ? {
			role: 'user',
			time: Date.now(),
			label,
			content
		} : {
			role: AGENT_MESSAGE_ROLE,
			time: Date.now(),
			content,
			from: conv.id,
			type: "reply"
		});
		return (!state
			?"Delivered."
			:"Queued: agent is busy, message was appended to its inbox and will be dispatched later.");
	},
};

/**
 * @type {AiChat.FunctionTool<*>}
 */
const TerminateAgent = {
	name: 'TerminateAgent',
	description: "Terminate an agent, discard linger notifications. Only for agents that are failing to stop by themselves.",
	parameters: {
		type: 'object',
		properties: {
			agentId: { type: 'integer', },
		},
		required: ['agentId'],
	},
	title: prefixTitle("终止子智能体 #", "agentId"),
	script: NotifyAgent.script
};

/**
 * @type {AiChat.FunctionTool<*>}
 */
const ResumeAgent = {
	name: 'ResumeAgent',
	description: "Resume errored agents.",
	parameters: {
		type: 'object',
		properties: {
			agentId: { type: 'integer', },
		},
		required: ['agentId'],
	},
	title: prefixTitle("重试子智能体 #", "agentId"),
	script: NotifyAgent.script
};

GLOBAL_SETTINGS.push({
	id: "subagentDepth",
	name: "子智能体最大递归深度",
	_tab: "tools",
	type: "number",
	default: 3,
	min: 1,
	max: 10,
});

const hijackLoop = conv => {
	if (conv.meta?.owner != null) {
		subagentLoopWrapper({ agentId: conv.id });
		return false;
	}
};
//EVENT_BUS.on(['messageInject', 'ok'], hijackLoop);
EVENT_BUS.on('beforeLoop', hijackLoop);

const AGENT_CACHE = debugSymbol("AgentDefinitions");
EVENT_BUS.on('convCacheClear', (conv) => { delete conv[AGENT_CACHE]; });
async function initAgentCache(conv) {
	let agentCache = conv[AGENT_CACHE];
	if (!agentCache) {
		const index = {};
		let prompt = `<agents>
Available agent definitions:
---
`;

		const sortable = [];
		const [enqueue, finish] = createAsyncQueue();

		const loadDefinition = async (basePath) => {
			for (const [relPath] of await glob({
				path: basePath,
				pattern: "*.md",
				json: true
			}, 0, conv).catch(() => [])) {
				const path = basePath+"/"+relPath;
				await enqueue(async () => {
					const str = await readFile({
						path,
						format: 'frontmatter'
					}, {}, conv);

					const [metadata] = parseFrontmatter(str);
					if (!('name' in metadata)) return;

					index[metadata.name] = path;
					sortable.push(metadata)
				});
			}
		}

		if (conv.fs_type) await loadDefinition("agents");
		if (conv.mnt?.skills) await loadDefinition("~/skills/agents");
		await finish();

		sortable.sort((a, b) => stringCompare(a.name, b.name)).forEach(metadata => {
			prompt += metadata.name+":\n"+metadata.description+"\n\n";
		});

		return conv[AGENT_CACHE] = {
			index,
			prompt: sortable.length ? prompt + '</agents>' : ''
		};
	}

	return agentCache;
}

registerToolset("Subagent", "子智能体\n由其他助手处理子任务，当前助手汇总结果。", [CreateAgent, NotifyAgent, TerminateAgent, ResumeAgent, Wait], {
	default: true,
	async systemPrompt(conv) {
		const agentList = (await initAgentCache(conv)).prompt;
		return agentList;
		//return (agentList?agentList+'\n':'')+`<agent-id>${conv.id}</agent-id>`;
	}
});

JS_HOST_MODULES["agents"] = owner => {
	return ({
		async notifyAgent(id, content) {
			let target;
			if (id === owner.id || id === 0) {
				target = owner;
			} else {
				target = await findOwnAgent({ agentId: id }, owner);
			}

			return injectMessages(target, {
				role: 'user',
				time: Date.now(),
				label: `智能体脚本`,
				content
			});
		},
		async retry(content) {
			throw { name: RETRY_ERROR, message: content };
		}
	});
};