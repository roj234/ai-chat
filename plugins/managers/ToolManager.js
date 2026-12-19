import {openModal, showToast} from "/src/components/Layer.js";
import {highlightJsonLike} from "/src/markdown/highlight.js";
import {$cleanup, $computed, $derived, $state, $unwatch, $update, $watch, unconscious} from "unconscious";
import {VirtualList} from "unconscious/common/VirtualList.js";
import {addMCPServer, defaultGroups, toolScriptRegistry, toolset} from "/src/toolset.js";
import {renderMarkdownToElement} from "/src/markdown/markdown.js";

import "./ToolManager.css";
import "../persona_studio/PresetPanel.css";
import {CUSTOM_CONTROLS, ensureConversation, selectedConversation} from "/src/states.js";
import {onLoad} from "/src/hooks.js";
import {prettyError} from "/src/utils/utils.js";
import {getKV, setKV} from "/src/database.js";
import {MCPClient} from "/common/MCPClient.js";
import {getWindow, openWindow} from "/src/components/Windows.jsx";
import {currentCombinedConfig} from "/src/presets.js";
import {PLACEHOLDERS} from "/src/utils/placeholder.js";
import {AS_IS} from "@roj234/shared";
import {Icon_MCP} from "/src/components/Icons.jsx";

const mcps = $state([]);
let registeredMcps;

PLACEHOLDERS["mdfmt"] = `- Add a filename to code fences (e.g. \`\`\`html name="index.html") for preview/download. Omit it for snippets.
- Markdown supports basic HTML and inline style attributes. Use <table> for complex tables and <details>/<summary> for collapsible content.`;

const refreshTools = $derived(selectedConversation.ready);
const currentTools = $computed(() => {
	return Object.entries(toolset).filter(([k, v]) => v.description != null).map(([k, v]) => ({
		name: k,
		...v
	}));
}, [refreshTools]);

onLoad(() => {
	getKV('mcps', mcps);
	$watch(mcps, () => {
		registeredMcps && registeredMcps.forEach(close => close());
		registeredMcps = unconscious(mcps).map(({url, name, desc, ...rest}) => addMCPServer(url, name, desc, rest));
		$update(refreshTools);
	}, false);

	addEventListener("beforeunload", () => {
		registeredMcps && registeredMcps.forEach(close => close());
	});
});

const isActivated = (conv, mod) => conv.activatedModules?.has(mod);

const mcpChanged = () => {
	const arr = unconscious(mcps);
	setKV('mcps', arr.length ? arr : undefined);
	$update(mcps);
};

/**
 *
 * @return {[import("unconscious").Renderable, VirtualList]}
 */
function createList() {
	const list = <ul onClick.delegate{"input[type=checkbox]"}={async ({delegateTarget}) => {
		const key = delegateTarget.closest("li").dataset.name;

		await ensureConversation();
		const conv = unconscious(selectedConversation);
		if (!conv.activatedModules) {
			conv.tools = new Set;
			conv.activatedModules = new Set;
			//await toolScriptRegistry['Use'].script({modules: [...defaultGroups]}, {}, conv);
			//$update(selectedConversation);
		}

		const Use = toolScriptRegistry['Use'];
		const state = isActivated(conv, key);
		const modules = [key];

		try {
			if (!state) {
				await Use.script({modules}, {}, conv);
			} else {
				const mods = new Set(conv.activatedModules);
				while (true) {
					let changed = false;
					for (const item of mods) {
						for (const key of modules) {
							if (toolset[item]?.depend?.includes(key)) {
								changed = true;
								mods.delete(item);
								modules.push(item);
							}
						}
					}

					if (!changed) break;
				}

				Use.undo({modules}, conv);
			}
		} catch (e) {
			showToast(prettyError(e), 'error', 0);
		}

		for (const name of modules) {
			const el = list.querySelector("li[data-name="+JSON.stringify(name)+"]");
			if (el) el.querySelector("input[type=checkbox]").checked = isActivated(conv, key);
		}
		$update(selectedConversation);
	}} />;

	const virtualList = new VirtualList({
		element: list,
		renderer(mod) {
			let desc = mod.uiDesc || mod.description;
			let name = mod.name;
			const pos = desc.indexOf('\n');
			if (pos < 0) {
				if (desc && desc.length < 36) {
					name = desc;
					desc = '';
				}
			} else {
				name = desc.slice(0, pos);
				desc = desc.slice(pos+1);
			}

			const item = <li data-name={mod.name}>
				<div className="summary">
					{renderMarkdownToElement(<span className="name" title={mod.name}/>, name)}
					{mod.usable && <i className="ri-apps-2-ai-line"/>}
					{mod.tools?.length && <small title={mod.tools.join("\n")}>{mod.tools.length} 个工具</small>}
					{mod.data === "MCP" && <div style="display:flex">
						<button
							className="edit-btn"
							onClick={() => {
								const idx = mcps.findIndex(mcp => mcp.name === mod.name);
								addOrEditMCPServer(mcps[idx], idx);
							}}
							title="编辑"
						>
							<i className="ri-edit-2-line"></i>
						</button>
						<button
							className="delete-btn"
							onClick={() => {
								const idx = mcps.findIndex(mcp => mcp.name === mod.name);
								openModal({
									title: "确认删除",
									message: <div dangerouslySetInnerHTML={highlightJsonLike(mcps[idx])}/>,
									accent: 'danger',
									onConfirm() {
										mcps.splice(idx, 1);
										mcpChanged();
										const vlIdx = virtualList.findIndex(mod);
										virtualList.items.splice(vlIdx, 1);
										virtualList.setItems(virtualList.items);
									}
								})
							}}
							title="删除"
						>
							<i className="ri-delete-bin-line"></i>
						</button>
					</div>}
					<input
						className="switch"
						type="checkbox"
						title="启用该项"
						checked={isActivated(selectedConversation, mod.name)}
					/>
				</div>
				{desc && renderMarkdownToElement(<div className={"md"}/>, desc)}
			</li>;

			if (mod.menu) item.addEventListener('contextmenu', mod.menu);

			return item;
		},
		keyFunc(item) {
			return toolset[item.name];
		},
		onReuse(node, item) {
			node.firstElementChild.lastElementChild.checked = isActivated(selectedConversation, item.name);
		}
	});

	return [list, virtualList];
}

async function addOrEditMCPServer(existed, existedIdx) {
	const prevUrl = existed?.url;
	const prevKey = existed?.key;

	openModal({
		type: "filter",
		title: `${existed ? "编辑" : "添加"}MCP服务器`,
		placeholder: existed,
		value: [
			{
				type: "input",
				name: "名称",
				placeholder: "建议 PascalCase",
				id: "name",
				pattern(name) {
					if (!/^[a-zA-Z0-9_-]+$/.test(name)) return "名称只能包含大小写字母数字斜杠下划线";
					const idx = mcps.findIndex(mcp => mcp.name === name);
					if (idx >= 0 && idx !== existedIdx) return "名称与现有MCP/工具集重复";
				},
				required: true
			},
			{
				type: "input",
				name: "服务器地址",
				placeholder: "支持 Streamable HTTP 和 SSE 协议",
				id: "url",
				pattern: /^https?:\/\/.+/,
				warning: "请输入正确的网址",
				required: true
			},
			{
				type: "secret",
				name: "API密钥",
				placeholder: "sk-xxxxxx",
				id: "key",
			},
			{
				type: "input",
				name: "简介",
				placeholder: "如：Online search",
				id: "desc"
			},
			{
				type: "radio",
				id: "usable",
				required: true,
				name: "模型自行激活 (必须填写简介)",
				choices: {
					"允许": true,
					"拒绝": false,
				},
				default: false
			},
			{
				type: "radio",
				id: "prefix",
				required: true,
				inline: true,
				name: "工具命名空间",
				choices: {
					"无": null,
					"前缀": true
				},
				title: {
					"前缀": "在MCP工具名称前添加MCP服务器名称"
				}
			},
		],

		confirmMessage: existed ? "保存" : "添加",

		async onConfirm(state) {
			const obj = unconscious(state);

			if (state.url !== prevUrl || state.key !== prevKey) {
				const client = new MCPClient(state.url, {key: state.key});
				try {
					await client.connect();
					obj.mode = client.mode;
				} catch (e) {
					showToast("连接失败:\n" + prettyError(e), 'error');
					return false;
				} finally {
					client.disconnect().catch(AS_IS);
				}
			}

			for (const key in obj) {
				if (!obj[key]) delete obj[key];
			}

			if (existed) mcps[existedIdx] = obj;
			else mcps.push(obj);
			mcpChanged();
		}
	});
}

CUSTOM_CONTROLS.push(
	<button className="ri-robot-2-line chip"
		style:display={() => currentCombinedConfig.modalities?.includes("tool") ? "" : "none"}
		class:active={() => selectedConversation.activatedModules?.size}
		onClick={async (e) => {
			e.preventDefault();
			await ensureConversation();

			const conv = unconscious(selectedConversation);
			const open = getWindow("skillManager");

			const ms = conv.activatedModules;
			if (!ms || (!open && !ms.size)) {
				conv.tools = new Set;
				conv.activatedModules = new Set;
				// See files.js
				await toolScriptRegistry['Use'].script({modules: [...defaultGroups]}, { firstOpen: true }, conv);
				$update(selectedConversation);
				$update(refreshTools);
			}

			if (open) return;

			openWindow({
				id: "toolManager",
				reuse: true,
				icon: <i className='ri-tools-line'/>,
				title: "工具、技能与 MCP 服务器",
				actions: <button className="btn ghost add-mcp" title="添加MCP服务器" onClick={() => addOrEditMCPServer()}><Icon_MCP /><i className="ri-add-line"/></button>,
				element: () => {
					const [el, vl] = createList();
					const cb = () => { vl.setItems(unconscious(currentTools)); };
					$watch(currentTools, cb);
					$cleanup(el, () => $unwatch(currentTools, cb));
					return <div className="preset-panel -tm">{el}</div>;
				},
				dock: "right",
				width: 400
			})
		}}
	>
		<div className="tooltip">工具</div>
	</button>
);