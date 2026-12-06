# 插件开发、RPG 管线与 ReactiveJSON

## 1. 前端插件与 `window.Aint`

前端插件通过 `plugins/PluginRegistry.js` 注册。对于不想重新编译的调试/轻量扩展，前端暴露了全局冻结对象 `window.Aint`（位于 `plugins/pluginApi.js`）：

- **状态访问**：`config`、`conversation`、`messages`、`conversations`、`currentCombinedConfig`、`toolScriptRegistry`、`plugins`（自由容器）
- **注册接口**：`registerToolset`、`registerCommand(name, desc, callback)`、`registerCodeBlockRenderer`、`registerSchemaMessageRole`
- **其他工具**：`markMessageDirty`、`ContentPart`、`EVENT_BUS`、`JS_HOST_MODULES`、`JS_SANDBOX_MODULES`

> **重要（3.7.0+）**：修改消息内容后**必须**调用 `markMessageDirty(message)`，否则改动不会持久化到数据库。

### 注册自定义工具
```js
const GetTime = {
	name: "GetTime",
	description: "Get current date, time and timezone",
	script: () => new Date().toString()
};

window.Aint.registerToolset("GetTime", "获取当前时间", [GetTime], {
	usable: true
});
```

### 注册代码块渲染器
```js
window.Aint.registerCodeBlockRenderer("mermaid", (code, language, node, is_finished) => {
	// 返回 true 允许增量更新文本（等待代码块闭合再渲染）
	if (!is_finished) return true;
	// 若渲染会改动 node.textContent，需保存到 dataset.text 供复制按钮使用
	node.dataset.text = code;
	// 在此操作 DOM 节点 node
});
```

---

## 2. 后端插件与 `AiChatAPI`

- **目录约定**：新建 `backend/plugins/<插件名>/main.js`，`export default function (router, workspace) { ... }` 注册路由。
- **启用方式**：将插件文件夹名加入 `backend/config.js` 的 `PLUGINS` 数组，重启服务即可。
- **内置参考示例**：`backend/plugins/` 下的 `characterViewer`、`weather`、`codeGraph`；类型定义见 `backend/types.d.ts`。
- **全局工具 `globalThis.AiChatAPI`**：提供 `MCPServer`、`LRUCache`、`ACL`、`ZipReader`、`jsonFetch`、`cachePreparedSql`、`parseProviderFile`、`advancedLLMProxy`（注意区分前端的 `window.Aint` 与后端的 `AiChatAPI`）。

---

## 3. RPG 管线概述

RPG 管线基于 `response_format` 的**约束采样（Strict JSON Schema）**与**流式 JSON 解析**，避免依赖正则或让模型死记复杂 XML 模板，使模型注意力集中在叙事上（注意：管线解决格式语法稳定性，不替代模型本身的叙事质量）。

四个组成部分：
1. **流式 JSON 解析（已完成 MVP）**：边接收 JSON 边增量渲染 Markdown、状态变量和选项按钮。可在 GUI 启用【GM工具箱】插件（参考 `plugins/gm_kit/schema/StoryTurn.js`），用 `/turn "一句话"` 测试。
   - *限制*：依赖正规 API 的严格 `response_format`；宽松 JSON5 模式下无法修复中文逗号等错误。
2. **AI 原生 JSON 编辑器（已完成）**：默认启用的【JsonEditor】工具集。
3. **世界对象模型（探索中）**：地点、人物等标准化对象脚手架与技能。
4. **RP Harness（部分完成）**：包含 `GMToolkit`（骰子/计时器/变量/看板）、`JsonEditor`、子智能体、文件系统与安全代码沙箱。

---

## 4. ReactiveJSON 流式界面开发指南

基于 Unconscious 响应式框架，实现“文字和组件随 JSON 流增量生长”的交互消息 UI（完整参考见 `plugins/rpg/example/StoryTurn.js`）。

### 核心原语
- `$foreach(list, callback)`：数组增量渲染，新增项只挂载新 DOM，不重绘已有节点。
- `$once(source, callback)`：仅当数据首次变为非空时挂载一次（适合可选的思考过程、选项容器等）。
- `createReactiveMarkdown(container, value)`：将 JSON 中的字符串字段渲染为流式打字机 Markdown。
- `unconscious(value)`：从响应式代理中读取原始值。
- `registerSchemaMessageRole(id, name, renderer, composer?, schema?)`：注册自定义 Schema 消息角色。

### 三步开发模式

// FIXME 适配新的 Frames API

**1. 定义 JSON Schema 并发起请求（`runSchemaRole`）**
```js
import { messages } from "/src/states.js";
import { USER_PROMPT } from "/plugins/pluginApi.js";

const ID = 'my/storyEngine';
const schema = {
	type: "object",
	properties: {
		reasoning: { type: "string" },
		character: { type: "string" },
		dialogue: { type: "string" },
		inventory: { type: "array", items: { type: "string" } },
		suggested_choices: { type: "array", items: { type: "string" } }
	},
	required: ["character", "dialogue"]
};

async function sendAction(messages_, prompt) {
	const schema_ = structuredClone(schema);
	// userPrompt 角色：界面显示 content，实际发送给模型的是 [USER_PROMPT]，结束后还原为 user
	messages_.push({
		role: "userPrompt",
		time: Date.now(),
		content: prompt,
		[USER_PROMPT]: `${schemaToPrompt(schema_, config.jsonSupport)}\n\n## 用户输入\n${prompt}`
	});
	const assistantResponse = await runSchemaRole(ID, schema_, messages_, {
		think: false,
		max_completion_tokens: Math.max(8192, prompt.length),
	});
}
```

**2. 编写响应式渲染函数**
```jsx
import { $foreach, unconscious } from "unconscious";
import { $once, createReactiveMarkdown, registerSchemaMessageRole } from "/common/ReactiveJSON.js";

function renderStory(val) {
	return [
		<header>👤 {() => unconscious(val.character) || "加载中..."}</header>,
		$once(val.reasoning, () => <div class="reasoning">{val.reasoning}</div>),
		{createReactiveMarkdown(<div class="dialogue" />, val.dialogue)},
		<div class="items">
			{$foreach(val.inventory, (item) => <span class="tag">{item}</span>)}
		</div>,
		$once(val.suggested_choices, () => (
			<div class="choices" onClick.delegate={"button"}={({ delegateTarget }) => {
				sendAction(messages, delegateTarget.textContent);
			}}>
				{$foreach(val.suggested_choices, (choice) => <button>{choice}</button>)}
			</div>
		))
	];
}
```
> 由于 DOM 节点是增量产生的，你可以用 CSS 添加动画，它们不会被重置

**3. 注册渲染器（与可选斜杠命令）**
```js
import { COMMAND_REGISTRY } from "/src/commands.js";

const composer = ({ content }, output) => {
	output.push({ role: "assistant", content: JSON.stringify(content) });
};

registerSchemaMessageRole(ID, '故事渲染器', renderStory, composer, schema);
COMMAND_REGISTRY["say"] = [(args) => sendAction(messages, args[0].trim()), "命令描述"];
```

### 常见陷阱
- **条件判断必须解包代理**：代理对象本身永远为 truthy，不能直接写 `val.location ? ...`，必须写成 `() => unconscious(val.location) ? ...`。
- **字段名冲突 `value`**：`value` 是响应式内部关键字，若 Schema 字段叫 `value`，需写 `() => unconscious(item).value`。
- **`$once` vs 直接绑定**：`$once` 只挂载一次不销毁；若字段值后续会动态变化，直接绑定 `{val.text}` 即可。
