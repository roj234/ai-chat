import "./StoryTurn.css";
import {$once, createReactiveMarkdown, registerSchemaMessageRole, schemaToPrompt} from "/common/ReactiveJSON.js";
import {$foreach, unconscious} from "unconscious";
import {abortCompletion, config, ensureConversation, messages, selectedConversation} from "/src/states.js";
import {COMMAND_REGISTRY} from "/src/commands.js";

import {UpdateVariable} from "../Variables.js";
import {runTools} from "/src/toolset.js";
import {getRandomString} from "/src/utils/utils.js";
import {USER_PROMPT, USER_PROMPT_ROLE} from "../../pluginApi.js";
import {runSchemaRole} from "../JSONSchemaDemo.js";
import {resolvePreset} from "/src/presets.js";
import {markMessageDirty} from "/src/database.js";

const ID = 'my/storyTurn';
const GUIDELINE = '*动作* \"说话\" *-思考-* 叙述';

// 假设最新消息为index 0
// 1. [0, summaryDepth) 发送完整的 story 字段
// 2. [summaryDepth, ) 发送 summary 字段
// 3. 更长部分应该通过支持召回的上下文管理策略实现，例如主动或被动向文件系统总结
// 其中 第二部分每当属于它的消息索引可以整除 summaryInterval 时才会更新前缀
//
// 变量更新完全是实验性的，也许应该通过DM主代理方案。
// 不使用命令的话如何通过代码调用SchemaRole？
// 如何JSX解析甚至让LLM自己编写SchemaRole？
const memoryConfig = {
	// 到该对话深度开始使用 summary 字段，根据模型上下文和你的输出字数调
	summaryDepth: 20,
	// 深度达标之后，间隔多少条消息更新 summary 前缀状态，这会导致缓存失效
	summaryInterval: 20,
};

/**
 * 兄弟，这不比预设牛逼？
 * @type {OpenAI.ObjectSchema}
 */
const schema = {
	type: "object",
	properties: {
		// CoT 推演
		reasoning: {
			type: "string",
			description: "展开思考和推理，设想本回合各个角色的行为，发生在何时、何地、做出什么动作，产生什么行动。时间需要前进"
		},

		location: {
			type: "string",
		},
		date: {
			type: "string",
			description: "日期与时间",
		},

		story: {
			type: "string",
			description: "正文"
		},

		summary: {
			type: "string",
			description: "200字以内描述本回合发生了什么"
		},

		variables: {
			type: "array",
			description: `Update structured state such as inventories, HP, scores, flags, and other simulation data.
Variable naming: camelCase

Operation semantics:

- set     Overwrite: accepts any type. Missing intermediate objects are auto-created.
          Use \`/-\` as the final segment to append to an array (eg: \`/inventory/items/-\`).
- plus    Numeric delta: target must be a number; \`value\` is added as an increment (negative = decrement). If the path does not exist, baseline is 0.
- delete  Remove target: omit \`value\`. 
          Array element target will be spliced: delete "/inventory/items/1" -> splice index 1`,
			items: UpdateVariable.parameters
		},

		suggested_choices: {
			type: "array",
			maxItems: 4,
			description: "为{{user}}提供的选项建议（对话或行动），"+GUIDELINE,
			example: ["拔出腰间的生锈铁剑，正面迎战无头骑士。", "“今天天气真不错，对吧？”"],
			items: {
				type: "string",
			}
		}
	},
	required: [
		"reasoning",
		"location",
		"date",
		"story",
		"summary",
		"variables",
		//"suggested_choices",
	],
	additionalProperties: false
};

/**
 * 生成函数 (WIP)
 * @param {Partial<AiChat.Message>[]} messages
 * @param {string} prompt
 */
const sendAction = async (messages, prompt) => {
	await ensureConversation();
	if (unconscious(abortCompletion)) return;

	let schemaToLLM = schema;
	let promptPrefix = '';
	const ps = await resolvePreset(unconscious(selectedConversation));
	const enableThink = ps.reasoningEffortPath?.endsWith(',i') ? ps.reasoningBudget > 0 : ps.reasoningEffort !== 'off';
	if (enableThink) {
		//promptPrefix = "\n\n"+schema_.properties.reasoning.description;
		schemaToLLM = structuredClone(schema);
		delete schemaToLLM.properties.reasoning;
		schemaToLLM.required.shift();
	}

	const time = Date.now();
	messages.push({
		role: USER_PROMPT_ROLE,
		time,
		content: prompt,
		[USER_PROMPT]: `${schemaToPrompt(schemaToLLM, config.jsonSupport)}${promptPrefix}

### "story" format

Narration
\`\`\`
The city shows.
\`\`\`

Actions
\`\`\`
*He walked across the room and stared out the window.*
\`\`\`

Inner Thoughts
\`\`\`
*-I wonder what she's thinking.-*
\`\`\`

Dialogue
\`\`\`
Alex (Curious): "What do you see out there?"
\`\`\`

除非另有要求，使用中文进行对话

## 用户输入（${GUIDELINE}）

${prompt}`
	});

	await runSchemaRole(ID, schemaToLLM, messages, { max_completion_tokens: 8000, });
};

const onCompleted = async (conv, messages, assistantResponse) => {
	const jsonData = assistantResponse.content;

	const variables = jsonData.variables;
	if (variables) {
		assistantResponse.tool_calls = variables.map(item => ({
			id: "tc_"+getRandomString(8),
			type: "function",
			function: {
				name: "UpdateVariable",
				arguments: JSON.stringify(item)
			}
		}));

		const conv = unconscious(selectedConversation);
		conv.variables ??= {};

		// TODO 处理变量更新失败
		await runTools(assistantResponse, {
			...conv,
			tools: new Set(["UpdateVariable"])
		}, true);
	}
};

/**
 * 渲染函数
 * @param {import("unconscious").Reactive<Schema.StoryTurn>} val
 * @return {import("unconscious").Renderable}
 */
const renderer = (val) => {
	return <div className="story">
		<header>
			<span>📍 {() => unconscious(val.location) || "加载中..."}</span>
			<span>{() => unconscious(val.date) || "--"} 📅</span>
		</header>
		{$once(val.reasoning, () => createReactiveMarkdown(<div className="reasoning md" />, val.reasoning))}
		{createReactiveMarkdown(<div className="dialogue md"/>, val.story)}
		<details className="footer" style={() => unconscious(val.summary) ? "" : "display:none"}>
			<summary>小结</summary>
			<div className="summary">{val.summary}</div>
			<div className="variables">
				{$foreach(val.variables, (item) => (
					<span>{item.pointer} {item.operation} {() => JSON.stringify(unconscious(item).value)}</span>
				))}
			</div>
		</details>
		{$once(val.suggested_choices, () => <div className="rp-choice" onClick.delegate{"button"}={({delegateTarget}) => {
			sendAction(messages, delegateTarget.textContent);
		}}>
			{$foreach(val.suggested_choices, (item) => <button>{item}</button>)}
		</div>)}
	</div>
};

/**
 * 提示词构造函数
 * @param {AiChat.AssistantMessage & { content: StoryTurn }} msg
 * @param {OpenAI.Message[]} output
 * @param {number} index
 * @param {number} length
 * @param {AiChat.Conversation} conv
 */
const composer = (msg, output, index, length, conv) => {
	const {content, tool_calls} = msg;

	if (content.suggested_choices) {
		// TODO 删除深响应后这个操作不更新HTML了
		delete content.suggested_choices;
		markMessageDirty(msg);
	}

	// 删掉思考过程、变量更新等字段
	const {reasoning, variables, ...data} = content;

	const alignedSummaryLength = Math.floor(length / memoryConfig.summaryInterval) * memoryConfig.summaryInterval;
	if (alignedSummaryLength - index >= memoryConfig.summaryDepth) delete data.story;
	else delete data.summary;

	output.push({
		role: "assistant",
		tool_calls: tool_calls?.map(({result, ...call}) => call),
		content: JSON.stringify(data)
	});

	if (tool_calls) {
		for (let i = 0; i < tool_calls.length; i++) {
			output.push({
				role: "tool",
				tool_call_id: tool_calls[i].id,
				content: tool_calls[i].result.content,
			});
		}
	}
};

// 注册渲染器
registerSchemaMessageRole(ID, '结构化叙事 (参考实现)', renderer, composer, {
	...schema,
	required: [
		"story",
		"summary"
	]
}, onCompleted);

// 注册命令
COMMAND_REGISTRY["turn"] = [
	(args) => {
		sendAction(messages, args[0].trim());
	},
	"再来一回合！"
];