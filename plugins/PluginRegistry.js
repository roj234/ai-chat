// 预装插件
// 记住输入框
import "./persistInputBox.js";
// Blob ServiceWorker 缓存
import "./blobCacheAndVirtualUrl.js";
// 对话原始数据编辑
import "./conversationEditor.js";
// Blob管理器
import "./managers/BlobManager.index.js";
// 搜索消息
import "./search.js";
// 连接测试插件，测试端点是否可用
import "./testConnection.js";
// 自动补全模型ID
import "./modelIdCompletion.js";
// 工具管理器
import "./managers/ToolManager.js";
// 自定义背景和字体
import "./customBackground.js";
// 消息缓存管理
import "./session-cache.js";
// 模型切换
import "./PresetFastSwitch.js";
// 思考强度切换
import "./thinking_slider/thinking-slider.js";
// LLM调用统计
import "./log_viewer/index.js";
// 文档查看器
import "./DocumentLink.js";

// AGENTS.md 支持
import "./agent/agents-md.js";
// 文件系统、命令和代码执行
import "./agent/files.js";
// 技能
import "./agent/skills.js";
// 文件预览（异步模块，包含完整的VFS文件管理、预览、编辑，70KB）
import "./explorer/index.js";
// 助手预设
import "./assistant-profile.js";

// 预装工具
// JSON编辑
import "./tools/json_editor.js";
// 上下文压缩
import "./context/index.js";
// 任务列表
import "./tools/task_list.js";
// 子智能体
import "./tools/subagent.js";
// 记忆
import "./tools/memories.js";
// 对话建议
import "./tools/followupSuggestions.js";
// 角色扮演工具(Core)
import "./gm_kit/index.js";
// 时间感知
import "./time-sense.js";
// 耗时分析
import "./statistic/index.js";

// 内联代码的可选插件
import {registerConfigSync} from "./configSync.js";
import {registerMermaidRenderer} from "./mermaid.js";
import {registerRemoteControl} from "./remoteControl.js";

// 插件注册表
import "./PluginRegistry.css";

import {GLOBAL_SETTINGS} from "/src/settings.js";
import {config} from "/src/states.js";
import {renderMarkdownToElement} from "/src/markdown/markdown.js";
import {createTab} from "/src/components/SettingDialog.jsx";

/**
 * @type {Array<{
 *     name: string,
 *     description?: string,
 *     author?: string,
 *     version?: string,
 *     url?: string,
 *     defaultEnabled?: boolean,
 *     load: (function(): Promise<*>)
 * }>}
 */
const plugins = [
	{
		name: "Mermaid图表",
		description: `提供Mermaid图渲染能力
\`\`\`mermaid
flowchart LR
    A[需求] --> B[开发] --> C[测试] --> D[上线]
\`\`\``,
		defaultEnabled: true,
		load: registerMermaidRenderer
	},
	{
		name: "缓存保活",
		description: `如果你在使用沟槽的A畜大语言模型，想要雷霆大思考（人类版）时被5分钟缓存困扰，你可能需要它。\n在【模型】的【基础参数】中配置【缓存保活】选项中配置它，就可以每4分30秒发送一条 max_tokens 为 1 的消息，持续你设定的次数，保证缓存不过期。`,
		defaultEnabled: true,
		load: () => import("./kvcache-keepalive.js"),
	},
	{
		name: "被动上下文压缩",
		description: `通过 \`/compact\` 命令手动压缩上下文
注意：主动上下文压缩一直可用`,
		defaultEnabled: true,
		load: () => import("./context/passive-compaction.js")
	},
	{
		name: "远程控制",
		description: "两端都启用该插件，并且被控端在【通用】中允许远程控制，你即可控制它。\n目前版本在工具调用的审批上存在一些坑。",
		defaultEnabled: true,
		load: registerRemoteControl
	},
	{
		name: "本地推理扩展",
		description: "提供GUI加载和卸载Llama.cpp路由模式的模型",
		load: () => import("./llamaCpp.js")
	},
	{
		name: "角色扮演",
		description: "提供角色卡、世界书、预设等的基础支持",
		load: () => import("./persona_studio/PersonaStudio.js")
	},
	{
		name: "GM工具箱",
		description: "适用于角色扮演和/或TRPG的工具和图像和语音生成能力\n请查看[参考技能](aint-help://files/aint-rpm/SKILL.md)\n使用 `/turn <text>` 命令测试结构化故事，我认为这是AIRP的未来。\n\n> 未来即将到来。",
		load: () => import("./gm_kit/GMToolkit.js")
	},
	{
		name: "反输出审核",
		load: () => import("./contentFilter.js")
	},
	{
		name: "机器人 (实验性)",
		description: "开发中",
		load: () => import("./chatbot/chatbot.js")
	},
	{
		name: "控制台",
		description: "显示一个交互式JS控制台，可以运行JS代码并查看控制台日志",
		defaultEnabled: IS_ANDROID_BUILD,
		load: () => import("./debugger.js"),
	},
];

if (DB_MODE !== "local") {
	plugins.push({
		name: "配置备份还原",
		description: "切换数据库服务器时备份当前配置",
		defaultEnabled: true,
		load: registerConfigSync
	});
	plugins.push({
		name: "私信",
		description: "与其他用户聊天，使用 `/dm <user>` 打开界面，需要服务器支持",
		load: () => import("./DM.js")
	});
}

const pluginByName = new Map(plugins.map((def, idx) => [def.name, def]));
const loadedPlugins = (config.pluginOrder?.map(i => pluginByName.get(i)) || plugins.map(item => item.defaultEnabled&&item)).filter(Boolean);

export const onPluginLoaded = Promise.all(loadedPlugins.map(i => i.load()));

let pluginListContainer;
let detailPanel;

const updatePluginSet = () => {
	config.pluginOrder = [...pluginListContainer.childNodes].map(el => el.querySelector(".switch").checked && el._key).filter(Boolean).map(i => i.name);
}

const setDetails = (plugin, self) => {
	pluginListContainer.querySelector(".active")?.classList.remove("active");
	self.classList.add("active");

	const idx = loadedPlugins.indexOf(plugin);
	const det = <template>
		<div className="detail-header">
			<h2>{plugin.name}</h2>
			{idx >= 0 ? <span className="status-badge enabled">已启用</span> : <span className="status-badge">未启用</span>}
		</div>
		<div className="detail-meta">
			<div className="meta-item"><span className="label">作者</span> {plugin.author||"Roj234"}</div>
		</div>
		{plugin.description && renderMarkdownToElement(<div className="md"/>, plugin.description)}
	</template>;

	detailPanel.replaceChildren(...det.childNodes);
};

const pluginManager = <div className="plugins">
	<aside className="msidebar" ref={pluginListContainer}>
		{plugins.map((item) => {
			const el = <div className="item" onClick={(e) => setDetails(item, el)} _key={item}>
				<span className="plugin-info">
					<b className="plugin-name ellipsis">{item.name}</b>
					<span className="plugin-author ellipsis">{item.author || '系统'}</span>
				</span>
				<input type={"checkbox"} className="switch" onClick.stop={updatePluginSet}
					   checked={loadedPlugins.includes(item)}/>
			</div>;
			return el;
		})}
	</aside>
	<main className="detail" ref={detailPanel}/>
</div>;

createTab('_plugins', '插件', 'ri-apps-2-line', [pluginManager]);
GLOBAL_SETTINGS.push({id: "pluginOrder",});

