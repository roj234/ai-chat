import {parseJson5} from "@roj234/stream-json";
import {auxSmallScreen, config, PP_AUTO, PP_INTERACTIVE, PP_SUPERVISED, PP_UNATTENDED} from "./states.js";
import {$derived, $watch, isPureObject, unconscious} from "unconscious";
import {webviewSetUserAgent} from "/vendor/jsBridge.js";
import {onLoad} from "./hooks.js";
import {toolScriptRegistry} from "./toolset.js";
import {inspect} from "@roj234/util-inspect";
import {showToast} from "./components/Layer.js";

const defaultSystemPrompt = `You are {{model}}, a helpful assistant.
{{modelPrompt}}
{{tools}}
<markdown-format>
{{mdfmt}}{{htmlTag}}
</markdown-format>
<date>{{month}}</date>
{{#AGENTS.md}}`;

const defaultTitlePrompt = `### Title Requirements
- Language: 简体中文
- Length: 4–20 characters
- Quality: Specific enough to be **instantly recognizable** in a long conversation list
- Derivation: Distill the core topic from the conversation, not a generic label
- If no clear topic (e.g. "Hello"), return \`{"title":""}\`

### ✅ Examples
- "AES-CBC 加解密的随机访问性能分析"

### ❌ Invalid Examples - DO NOT DO
- "收到，请提供系统提示": Not a title; prompt injection pattern
- "修复代码bug": Too vague - which bug? which code?
- "Windows 上的目录连接点和符号链接的区别以及如何创建": Too long`;

export {defaultSystemPrompt, defaultTitlePrompt};

export const GLOBAL_SETTINGS = [
	{
		_db: true,
		id: "generateTitle",
		name: "标题生成模式",
		type: "radio",
		required: true,
		choices: {
			"关闭": false,
			"模型总结": true,
			"DeepSeek": "ds"
		},
		title: {
			"DeepSeek": <>仅支持官方API，<a className="ri-external-link-line" href="https://api-docs.deepseek.com/zh-cn/guides/conversation_title">详见此处</a></>
		}
	},
	{
		_db: true,
		id: "titleModel",
		name: "标题总结模型",
		type: "input",
		inline: true,
		placeholder: "点击打开下拉菜单"
	},
	{
		name: "© 2025-2026 Roj234, Made with ❤",
		_order: 99, // 总是最后一个
		_id: "aux",
		type: "element",
		element: <div className={"choice-scroll"}>
			<a target="_blank" href={"https://github.com/roj234/ai-chat"}><i className="ri-external-link-line" />项目主页</a>
		</div>,
	},
	//model
	{
		_tab: "provider",
		_group: "provider",
		id: "provider",
		name: "供应商名称",
		type: "input",
		placeholder: "示例: 猫娘中转站",
		title: "留空使用API域名。",
		pattern: /^[^\x00-\x1F\x7F|<>"*?:]{1,24}$/,
		warning: "不能超过24字符或包含特殊字符"
	},
	{
		_tab: "provider",
		_group: "provider",
		id: "endpoint",
		name: "API 地址 (OpenAI 兼容)",
		type: "input",
		pattern: /^(@|\/|https?:\/\/)/,
		warning: "请输入正确的API地址",
		placeholder: "https://api.openai.com/v1",
	},
	{
		_tab: "provider",
		_group: "provider",
		id: "accessToken",
		name: "API 密钥",
		type: "secret",
		placeholder: "sk-...",
	},

	{
		_tab: "provider",
		_group: "provider",
		name: "请求优化",
		type: "multiple",
		choices: {
			"流式序列化": "streamDuplex",
			"消息引用": "useRefs"
		},
		title: {
			"流式序列化": "流式发送请求，避免在JS中构造超大的JSON字符串\n傻逼谷歌只支持HTTP/2否则我就常开了还做什么选项",
			"消息引用": "需要 SSE 代理后端\n引用服务端缓存的消息节省流量\n在标准OpenAI兼容后端上启用会报错"
		},
	},
	{
		_tab: "provider",
		_group: "provider",
		id: "sessionIdField",
		name: "对话标识字段",
		type: "input",
		placeholder: "示例: x-opencode-session",
		title: "在受支持 API （如OpenRouter/OCG）中维护缓存亲和与滥用防范\n"
			+ "请求头注入：输入请求头名称\n请求体注入：输入以/开头的JSONPointer路径\n"
			+ "session_id = sha256(user_id+'\\x00'+first_message_id)[0:8]\n",
	},
	{
		_tab: "provider",
		_group: "provider",
		id: "userIdField",
		name: "用户标识字段 (规则同上)",
		type: "input",
		placeholder: "示例: /user",
	},
	{
		_tab: "provider",
		_group: "provider",
		id: "userId",
		name: "用户标识",
		type: "input",
		placeholder: "留空以随机生成",
	},
	// model
	{
		_tab: "model",
		_group: 'model',
		id: "model",
		name: "模型 ID",
		type: "input",
		placeholder: "支持从提供商补全",
		pattern: /^[^\x00-\x1F\x7F|<>"*?]+$/,
		warning: "不能包含特殊字符"
	},
	{
		_tab: "model",
		_group: 'model',
		id: "name",
		name: "显示名称",
		placeholder: "留空使用 ID",
		type: "input",
		inline: true,
	},
	{
		_tab: "model",
		_group: 'model',
		id: "mode",
		name: "工作模式",
		type: "radio",
		choices: {
			"聊天补全": 'chat',
			"文本补全": 'completions'
		},
		title: {
			"聊天补全": "/chat/completions",
			"文本补全": "/completions\n弃用，仅用于推理调试\n只支持纯文本输入",
		},
		required: true,
	},
	{
		_tab: "model",
		_group: 'model',
		id: "template",
		name: "聊天模板 (Chat Template)",
		title: "将消息对象数组转换为字符串的 JavaScript 函数，类似 chat_template.jinja。",
		type: "textbox",
		placeholder: "messages.map(m => `${m.role}: ${m.content}`).join('\\n\\n')+'\\n\\nassistant: '",
		warning: "要求：返回字符串的函数，参数为 messages: [{role: 'user' | 'assistant' | 'system', content: string}] 数组"
	},
	{
		_tab: "model",
		_group: 'model',
		id: "max_completion_tokens",
		name: "最大回复长度 (max_tokens)",
		title: "单次回复的最大 token 数量。过小会导致回答被截断。\n0 为无限制（服务商默认值）。",
		type: "number",
		min: 0,
		max: 65536,
		default: 20000,
		unit: "Tok"
	},
	{
		_tab: "model",
		_group: 'model',
		id: "modalities",
		name: "能力",
		type: "multiple",
		choices: {
			"图像": 'image',
			"音频": 'audio',
			//"视频": 'video',
			"工具": "tool",
		}
	},
	{
		_tab: "model",
		_group: 'model',
		id: "forceThink",
		name: "推理开关",
		type: "radio",
		choices: {
			"存在": null,
			"仅推理": true,
			"仅非推理": false,
		},
		required: true,
		inline: true,
	},
	{
		_tab: "model",
		_group: 'model',
		id: "imageLongLimit",
		name: "图像长边限制",
		type: "number",
		min: 512,
		max: 4096,
		step: 256,
		default: 2048,
		unit: "px",
		title: "超过时按长边等比缩小。"
	},
	{
		_tab: "model",
		_group: 'model',
		id: "imageSizeLimit",
		name: "图像体积限制",
		type: "number",
		min: 0.1,
		max: 10,
		step: 0.1,
		default: 0.5,
		title: "超过时降低质量压缩体积。",
		unit: "MiB",
		inline: true,
	},
	{
		_tab: "model2",
		_group: 'model',
		id: "supportedEfforts",
		name: "支持的推理等级",
		type: "multiple",
		choices: {
			"minimal": "minimal",
			"low": "low",
			"medium": "medium",
			"high": "high",
			"xhigh": "xhigh",
			"max": "max",
			"ultra": "ultra",
		},
		default: ['low', 'high', 'max'],
		required: true
	},
	{
		_tab: "model",
		_group: 'model',
		id: "reasoningEffort",
		name: "推理等级",
		type: "radio",
		choices: {
			"关": "none",
			"最低": "minimal",
			"低": "low",
			"中": "medium",
			"高": "high",
			"超高": "xhigh",
			"最大": "max",
			"超级": "ultra",
		},
		default: "high",
		required: true
	},
	{
		_tab: "model",
		_group: 'model',
		id: "reasoningBudget",
		name: "推理预算",
		type: "number",
		min: 0,
		max: 131072,
		default: 0,
		step: 1024
	},
	{
		_tab: "model",
		_id: "re",
		name: "推理预算 (新对话初始值)",
		type: "element",
		element: <div />
	},
	{
		_tab: "model2",
		_group: 'model',
		id: "modelPrompt",
		name: "提示词变量",
		title: "使用 {{modelPrompt}} 引用，这个配置跟随模型",
		type: "textbox",
		default: ""
	},
	{
		id: "maxContext",
		type: "number",
		_tab: "model",
		_group: "model",
		name: "上下文窗口",
		min: 0,
		max: 1048576,
		step: 1024,
		default: 262144,
		unit: "Tok"
	},
	// model2
	{
		_tab: "model2",
		_group: 'model',
		id: "canPrefill",
		name: "助手消息预填充 (Assistant Prefill)",
		title: "在回复因长度或网络原因中断时继续。\n闭源模型一般不支持。",
		type: "radio",
		required: true,
		choices: {
			"不支持": false,
			"支持": true
		}
	},
	{
		_tab: "model2",
		_group: 'model',
		id: "prefillPath",
		name: "预填充参数映射",
		title: "格式：<JSON Pointer>[,启用值] (缺省 true)",
		pattern: /^[a-z_/]+(,.+)?$/i,
		placeholder: "/prefix",
		warning: "请输入有效的 JSON Pointer",
		type: "input",
		inline: true,
	},
	{
		id: "stripCoT",
		_tab: 'model2',
		_group: 'model',
		name: "清理历史消息中的思维链",
		title: "不影响数据，只控制如何发送到API",
		type: "radio",
		required: true,
		choices: {
			"不移除": null,
			"移除手动 CoT": 'm',
			"移除所有": true
		}
	},
	{
		_tab: 'model2',
		_group: 'model',
		id: "reasoningTogglePath",
		name: "推理开关参数映射",
		title: "格式：<JSON Pointer>,<启用值>,<禁用值>",
		pattern: /^([a-z_/])+(,[^,]+,[^,]+)?$/i,
		placeholder: "/reasoning/enabled,true,false",
		warning: "请输入有效的 JSON Pointer",
		type: "input"
	},
	{
		_tab: 'model2',
		_group: 'model',
		id: "reasoningEffortPath",
		name: "推理预算参数映射",
		title: "格式：<JSON Pointer>,<数据类型: i 为整数(tokens) | s 为字符串(级别)>",
		pattern: /^[a-z_/]+(,[si])?$/i,
		placeholder: "/reasoning_effort,s",
		warning: "请输入有效的 JSON Pointer",
		type: "input"
	},
	{
		_tab: "model2",
		_group: 'model',
		id: "maxTokensPath",
		name: "最大输出参数映射",
		title: "格式：<JSON Pointer>",
		pattern: /^[a-z_/]+$/i,
		placeholder: "/max_tokens",
		warning: "请输入有效的 JSON Pointer",
		type: "input",
		default: ""
	},
	{
		_tab: "model2",
		_group: 'model',
		id: "jsonSupport",
		name: "结构化输出能力",
		type: "radio",
		required: true,
		choices: {
			"无": 0,
			"对象": 1,
			"Schema 严格": 2,
			"Schema 完全": 3
		}
	},
	{
		_tab: "model2",
		_group: 'model',
		id: "toolChoiceSupport",
		name: "工具选择能力",
		type: "radio",
		inline: true,
		required: true,
		choices: {
			"无": 0,
			"禁用工具": 1,
			"指定工具": 2,
		}
	},
	{
		_tab: "model2",
		_group: 'model',
		id: "imageAllowWebp",
		name: "Webp图片格式",
		type: "radio",
		required: true,
		choices: {
			"是": true,
			"否": false
		},
		default: false
	},
	{
		id: "cacheControl",
		type: "radio",
		_tab: "model2",
		_group: "model",
		name: "主动缓存写入 (OpenRouter规范)",
		inline: true,
		required: true,
		choices: {
			"关": null,
			"5分钟": "5m",
			"1小时": "1h",
		},
		default: null
	},
	{
		_tab: 'model2',
		_group: 'model',
		id: "additionalBody",
		name: "自定义请求体",
		title: "追加额外 JSON 请求体，覆盖软件默认值。",
		type: "textbox",
		placeholder: "{\n  \"stream_options\": { \"include_usage\": true },\n}",
		pattern(value) {
			let data = parseJson5(value);
			if (!isPureObject(data)) return "必须是JSON对象";
			return [data];
		},
		load: (obj) => obj && inspect(obj),
	},
	// model
	// sampling
	{
		id: "temperature",
		_tab: 'sampling',
		_group: 'sampling',
		name: "Temperature",
		title: "控制生成的随机性。值越低回答越严谨，值越高越具创意。\n设为 1 使用服务商默认值。",
		type: "number",
		min: 0,
		max: 2,
		step: 0.1,
		default: 1
	},
	{
		id: "top_p",
		_tab: 'sampling',
		_group: 'sampling',
		name: "Top-P",
		title: "核采样 (Nucleus Sampling)。仅从累积概率达到 P 的词元中选择，平衡连贯性与多样性。\n设为 1 使用服务商默认值。",
		type: "number",
		min: 0,
		max: 1,
		step: 0.01,
		default: 1
	},
	{
		id: "top_k",
		_tab: 'sampling',
		_group: 'sampling',
		name: "Top-K",
		title: "仅从概率最高的前 K 个词元中采样。防止模型产生生僻词。\n设为 0 使用服务商默认值。",
		type: "number",
		min: 0,
		max: 100,
		step: 1,
		default: 0
	},
	{
		id: "min_p",
		_tab: 'sampling',
		_group: 'sampling',
		name: "Min-P",
		title: "仅保留概率 ≥ 最高概率 × P 的词元，效果比 Top-P 更自然。\n设为 0 使用服务商默认值。",
		type: "number",
		min: 0,
		max: 1,
		step: 0.01,
		default: 0
	},
	{
		id: "frequency_penalty",
		_tab: 'sampling',
		_group: 'sampling',
		name: "频率惩罚",
		title: "基于词元出现的次数进行惩罚，降低重复用词，过高的值可能导致模型胡言乱语。\n设为 0 使用服务商默认值。",
		type: "number",
		min: -2,
		max: 2,
		step: 0.05,
		default: 0
	},
	{
		id: "presence_penalty",
		_tab: 'sampling',
		_group: 'sampling',
		name: "存在惩罚",
		title: "基于词元是否出现进行惩罚，鼓励模型谈论新话题，增加输出内容的广泛性。\n设为 0 使用服务商默认值。",
		type: "number",
		min: -2,
		max: 2,
		step: 0.05,
		default: 0
	},
	{
		id: "stop",
		_tab: 'sampling',
		_group: 'sampling',
		name: "停止序列",
		title: "生成过程中遇到这些字符立即停止。填写 JSON 数组。",
		type: "input",
		default: "",
		placeholder: "[\"\\n\", \"User: \", \"###\"]",
		pattern(value) {
			let data = parseJson5(value);

			if (!Array.isArray(data)) return "不是字符串数组";
			for (const x of data)
				if (typeof x !== "string")
					return "不是字符串数组";

			return [data];
		},
		load: (obj) => obj && inspect(obj)
	},
	{
		id: "antiSlop",
		_tab: 'sampling',
		_group: 'sampling',
		name: "AntiSlop采样",
		title: "通过正则表达式禁止模型生成特定文本。填写 JSON 对象。\n比 logit_bias 更强大，支持递归回退。\n通常仅支持 vLLM / llama.cpp 等本地后端。\n暂不支持工具调用。",
		type: "textbox",
		placeholder: "{\n\"(?:不是|不再是|不再|并非|没有)[^，。！？]{1,10}，而是\": 1.0\n}",
		pattern(value) {
			let data = parseJson5(value);

			if (Array.isArray(data)) {
				let obj = {};
				for (const x of data) {
					new RegExp(x);
					obj[x] = 1;
					if (typeof x !== "string")
						return "不是字符串数组";
				}
				data = obj;
			} else {
				if (!isPureObject(data)) return "只接受数组或对象";

				for (const k in data) {
					const v = data[k];
					new RegExp(k);
					// 允许为0，方便禁用
					if (typeof v !== "number" || v < 0 || v > 1)
						return "概率必须是[0,1]之间的数字";
				}
			}

			return [data];
		},
		load: (obj) => obj && inspect(obj),
	},
	{
		id: "logit_bias",
		_tab: 'sampling',
		_group: 'sampling',
		name: "词元偏置 (Logit Bias)",
		title: "调整特定词元的概率。设置 100 会强制输出该词，-100 会完全禁用该词。通常用于引导模型使用或避开特定词汇。\n警告：应用于每个输出词元，因而没有描述的那么美好",
		placeholder: "{\n  \"\\n\\n\": -100\n}",
		type: "textbox",
		default: "",
		pattern(value) {
			let data = parseJson5(value);

			if (!isPureObject(data)) return "只接受对象";
			for (const k in data) {
				const v = data[k];
				if (typeof v !== "number")
					return "概率必须是数字";
			}

			return [data];
		},
		load: (obj) => obj && inspect(obj),
	},
	// sampling
	// prompt
	{
		_db: true,
		id: "systemPrompt",
		_tab: 'prompt',
		_group: 'prompt',
		name: "系统提示词 (弃用，请用【助手】功能)",
		title: "替换默认系统提示词，修改导致缓存立即失效。不影响子智能体。\n建议通过下方的下拉菜单保存模板，并通过 {{:名称}} 引用",
		type: "textbox",
		placeholder: defaultSystemPrompt
	},
	{
		_db: true,
		id: "titlePrompt",
		name: "标题总结提示词",
		title: "要求输出带title字段的JSON",
		_tab: "prompt",
		type: "textbox",
		placeholder: defaultTitlePrompt
	},
	{
		id: "parseThinkTag",
		name: "解析响应中的思维链XML标签 (<think> 等)",
		_tab: "prompt",
		type: "radio",
		required: true,
		choices: {
			"否": false,
			"是": true,
		},
	},
	// prompt
	// customize
	{
		id: "sound",
		_tab: "customize",
		name: "提示音",
		type: "radio",
		required: true,
		choices: {
			"静音": false,
			"生成结束时": "always",
			"后台或错误": "background"
		},
		title: {
			"生成结束时": "盯着网页太费时？\n生成完成后用声音提示，去做其他事吧！",
			"后台或错误": "当前标签页无焦点，或请求/工具调用出错时"
		}
	},
	{
		_tab: "customize",
		name: "系统通知",
		type: "element",
		element: <div className={"choice-scroll"}>
			<button className="btn ghost" onClick={() => Notification.requestPermission().then(p => showToast(p))}>申请权限</button>
		</div>
	},
	{
		_tab: "customize",
		name: "生成时",
		type: "multiple",
		choices: {
			"自动展开思考过程": "expandThinkBlock",
		}
	},
	{
		_tab: "customize",
		name: "更多选项",
		type: "multiple",
		choices: {
			"检查更新": "checkUpdate",
			"生成时防止睡眠": "wakelock",
		},
		title: {
			"生成时防止睡眠": "生成回复期间，阻止系统睡眠，避免生成中断",
		}
	},
	{
		id: "theme",
		_tab: "customize",
		name: "主题",
		type: "radio",
		required: true,
		choices: {
			"跟随系统": null,
			"浅色": "light",
			"深色": "dark"
		},
	},
	{
		_tab: "customize",
		id: "allowHTMLTags",
		name: "允许在 Markdown 中渲染的 HTML 标签",
		type: "multiple",
		choices: {
			"基本": "basic",
			"样式": "style"
		}
	},
	// customize
	// 因为模块加载顺序的原因 data 整个模块被拆分到 data-exchange.js 和 PresetDropdown.jsx 了
	{
		_db: true,
		id: "apiRetry",
		name: "API 错误重试",
		title: "仅限429等可重试错误。",
		type: "number",
		min: 0,
		max: 10,
		default: 3
	},
	{
		_db: true,
		id: "readTimeout",
		name: "读取空闲超时",
		title: "连续无文本增量（卡了）时自动重试。",
		unit: "秒",
		type: "number",
		min: 30,
		max: 600,
		step: 1,
		inline: true,
		default: 120
	},
	{
		name: "开发",
		type: "multiple",
		choices: {
			"请求审核": "reviewRequest",
			"记录响应": "logSSE",
			"临时对话": "temporaryChat",
			"不立即发送": "reviewMessage",
		},
		title: {
			"请求审核": "在API调用前预览请求体",
			"记录响应": "在控制台输出原始SSE流",
			"不立即发送": "点击发送按钮仅插入消息\n第二次点击请求LLM",
		}
	},
	{
		id: "pausePolicy",
		_tab: "tools",
		name: "执行模式",
		type: "radio",
		required: true,
		choices: {
			"后台": PP_UNATTENDED,
			"自动": PP_AUTO,
			"监督": PP_SUPERVISED,
			"介入": PP_INTERACTIVE
		},
		title: {
			"后台": "关闭动画，尽力防止中断",
			"监督": "输入框有内容就暂停",
			"介入": "出错时你选：改或继续"
		},
		default: PP_AUTO
	},
	{
		_db: true,
		id: "toolRetryLimit",
		_tab: "tools",
		name: "工具参数错误重试",
		title: "把错误交给模型前先尝试重新生成。",
		type: "number",
		min: 0,
		max: 3,
		step: 1,
		default: 0,
		inline: true,
	},
	{
		_db: true,
		id: "permittedTools",
		_tab: "tools",
		name: "全局工具批准配置",
		title: "手动批准加 ! 前缀；批准所有直接用 *",
		placeholder: "!Delete CreateAgent",
		type: "list",
		half: true,
		required: true,
		pattern(value) {
			value = value.trim();
			if (!value) throw '工具名称不能为空';
			if (value === '*') return;
			if (value === '!') value = value.slice(1);
			if (!toolScriptRegistry[value]) {
				const matches = Object.keys(toolScriptRegistry).filter(item => item.toLowerCase().startsWith(value.toLowerCase())).slice(0, 5).join(' ');
				throw '工具 '+value+' 不存在'+(matches.length ? '\n建议: '+matches:'');
			}

			return [value];
		}
	},
	{
		_db: true,
		id: "sb_secureEnv",
		_tab: "tools",
		name: "RunJS 秘密环境变量",
		title: "只能在符合正则域名的请求头中使用的隐式环境变量",
		placeholder: `{ OPENAI_API_KEY: { domain: "^https://api\\.openai\\.com/", value: "sk-abc123" } }`,
		type: "textbox",
		pattern(value) {
			let data = parseJson5(value);

			if (!isPureObject(data)) return "只接受对象";
			for (const k in data) {
				const v = data[k];
				if (typeof v !== "object" || !v.domain || !v.value)
					return "值必须是 { domain: string, value: string }";
			}

			return [data];
		},
		load: (obj) => obj && inspect(obj),
	},
	{
		_db: true,
		id: "sb_env",
		_tab: "tools",
		name: "RunJS 公开环境变量",
		title: "显式注入的环境变量——任何代码都可以读取",
		placeholder: "{ OPENAI_BASE_URL: \"https://api.openai.com/v1/chat/completions\" }",
		type: "textbox",
		pattern(value) {
			let data = parseJson5(value);

			if (!isPureObject(data)) return "只接受对象";
			for (const k in data) {
				const v = data[k];
				if (typeof v !== "string")
					return "值必须是字符串";
			}

			return [data];
		},
		load: (obj) => obj && inspect(obj),
	},
	{
		_db: true,
		id: "sb_secureUrl",
		_tab: "tools",
		name: "RunJS 网址白名单",
		title: "留空不限制。网址是包含协议的完整前缀（如 wss://），以 ^ 开头使用正则",
		placeholder: `https://api.openai.com/v1`,
		required: true,
		type: "list",
		pattern(value) {
			if (value[0] === '^') {
				try {
					new RegExp(value);
				} catch {
					return "请输入正确的正则表达式";
				}
			} else {
				try {
					new URL(value);
				} catch {
					return "请输入正确的网址";
				}
			}
		},
	},
	// logs
];

export const PROMPT_TEMPLATES = {
	"默认": "",
	"禁用 (完全无系统提示)": "nil"
};

// 数据库
if (DB_MODE !== 'local') {
	GLOBAL_SETTINGS.push({
		id: "db_servers",
		_tab: ["general", "data"],
		name: "数据库后端",
		title: "提供文件管理、多端同步、向量数据库等功能\n连接延迟最低的服务器（绕开NAT回环）\n切换需要刷新"+(DB_MODE === "mixed" ? "\n填写 :idb: 使用本地数据库" : ""),
		type: "list",
		pattern: (DB_MODE === "mixed" ? /^(?:(?:(?:https?:\/\/)?.*\/)?v2\/[^\/]+\/?|:idb:)$/ : /^(?:(?:https?:\/\/)?.*\/)?v2\/[^\/]+\/?/),
		warning: "请输入合法的后端地址 (.../api/v2/用户名)",
		placeholder: "api/v2/username",
		required: true
	}, {
		id: "db_pat",
		_tab: "data",
		type: "secret",
		placeholder: "个人访问密钥 (PAT)",
	});
}

const toggleFullscreen = () => {
	let elem = document.body;

	if (!document.fullscreenElement) {
		elem.requestFullscreen().catch((err) => {
			alert(`尝试启用全屏模式时出错：${err.message}（${err.name}）`);
		});
		screen.orientation?.lock('portrait-primary');
	} else {
		document.exitFullscreen();
		screen.orientation?.unlock();
	}
};

if (IS_ANDROID_BUILD) {
	const userAgent = navigator.userAgent;
	GLOBAL_SETTINGS.push({
		id: "userAgent",
		type: "input",
		name: "UserAgent",
		title: "用户代理字符串，可能需要修改以绕过风控",
		_group: "model",
		_tab: "model",
		placeholder: userAgent
	});
	onLoad(() => {
		$watch($derived(config.userAgent), () => {
			webviewSetUserAgent(config.userAgent);
		});
	});
	GLOBAL_SETTINGS.push({
		type: "element",
		name: "刷新页面",
		element: <div className={"choice-scroll"}>
			<button className="btn ghost" onClick={() => location.reload()}>刷新页面</button>
		</div>
	});
} else if (auxSmallScreen) {
	GLOBAL_SETTINGS.push({
		type: "element",
		element: <div style={{display: "flex", justifyContent: "space-between"}}>
			<button className="btn ghost" onClick={toggleFullscreen}>全屏</button>
		</div>
	});
} else {
	GLOBAL_SETTINGS.push({
		id: "width",
		_tab: "customize",
		name: "对话框宽度",
		type: "number",
		min: 500,
		max: 1500,
		step: 50,
		default: 800,
		unit: "px"
	}, {
		id: "sidebarWidth",
		_tab: "customize",
		name: "侧边栏宽度",
		type: "number",
		default: 300,
		min: 200,
		max: 1000,
		step: 50,
		unit: "px",
		inline: true
	})
}

export const BODY_PARAMETERS = GLOBAL_SETTINGS.filter(({id = "", _tab}) => (id !== 'antiSlop' && _tab === "sampling"));
BODY_PARAMETERS.forEach(item => item.body_id = item.id);

export const presetCategories = {};
for (const [k, v] of [
	["provider", "提供商"],
	["model", "模型"],
	["sampling", "采样参数"],
	["prompt", "系统提示"],
]) {
	presetCategories[k] = {
		id: k,
		name: v,
		keys: [],
		values: []
	}
}

// 删除过时的配置项
onLoad(() => {
	const keys = new Set(Object.keys(unconscious(config)));
	["name", "_new", "_dirty"].forEach(name => keys.delete(name));

	GLOBAL_SETTINGS.forEach((item) => {
		const {id, _group, type, choices} = item;
		if (undefined === item.default) {
			if (type === 'textbox' || type === "input") {
				item.default = "";
			} else if (type === "radio" && choices) {
				item.default = Object.values(choices)[0];
			}
		}

		if (!id) {
			if (_group) {
				if (typeof _group !== "string") {
					for (const [k, v] of Object.entries(_group)) {
						presetCategories[v].keys.push(k);
						presetCategories[v].values.push(item);
					}
				} else {
					if (type === "multiple") {
						Object.values(choices).forEach(k => {
							presetCategories[_group].keys.push(k);
							presetCategories[_group].values.push(item);
						});
					}
				}
			}

			if (type === "multiple") {
				Object.values(choices).forEach(k => keys.delete(k));
			}
		} else {
			if (_group) {
				presetCategories[_group].keys.push(id);
				presetCategories[_group].values.push(item);
			}
			keys.delete(id);
		}
	});

	for (let key of keys) delete config[key];
});