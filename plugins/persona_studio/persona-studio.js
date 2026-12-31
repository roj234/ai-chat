import {HTMLTagWhitelist, renderMarkdownToElement} from "/src/markdown/markdown.js";
import {
	auxMainlyTouch,
	config,
	EVENT_BUS,
	MessageRoles,
	messages,
	onConversationLoaded,
	onConversationSwitchOut,
	onConversationSwitchTo,
	selectedConversation,
	switchToConversation,
	updateMessageUI
} from "/src/states.js";
import {importConversationData, registerDataImportHandler} from "/src/data-exchange.js";
import {
	$cleanup,
	$computed,
	$derived,
	$foreach,
	$state,
	$store,
	$unwatch,
	$update,
	$watch,
	appendChildren,
	debugSymbol,
	unconscious
} from "unconscious";
import {GLOBAL_SETTINGS} from "/src/settings.js";

import {cloneNamed, downloadFile} from "/src/utils/utils.js";
import {parseImageMeta} from "/common/imate.js";
import {
	cloneState,
	DIFF_SNAPSHOT,
	DONE,
	isIDB,
	kvListDel,
	kvListGet,
	kvListGetKeys,
	kvListSet,
	markMessageDirty
} from "/src/database.js";
import {getToolParameters, registerToolset} from "/src/toolset.js";
import {openModal, showToast} from "/src/components/Layer.js";
import {Dropdown} from "/src/components/Dropdown.jsx";
import {createTab} from "/src/components/SettingDialog.jsx";
import {_CharacterEditor, _LorebookEditor, _PresetEditor, markDirty} from "./PresetPanel.jsx";
import {convertSTCharacter, convertSTLorebook, convertSTPreset, normalizeCRLF} from "./convert.js";
import {
	applyMacro,
	applyPreset,
	applyRenderReplace,
	createSimpleMacroContext,
	DEFAULT_USER_NAME,
	makeStory
} from "./prompt.js";
import {LorebookList, PresetList} from "./TagList.jsx";
import schema from "./schema.json";
import {compileSchema, validateAndShowError} from "unconscious/common/json-schema-utils.js";
import {onLoad} from "/src/hooks.js";
import {openJsonEditor} from "/src/components/JsonEditor.jsx";
import {base64DecodeToString} from "@roj234/shared/base64";
import {LorebookMatcher} from "./LorebookMatcher.js";
import {createFileSystemAsync, createVirtualFileSystem} from "../agent/index.js";
import {NestedMap} from "unconscious/common/NestedMap.js";
import {PROMISE_CATCH} from "/common/pure-utils.js";

import {closeWindow, openWindow} from "/src/components/Windows.jsx";
import {Icon_save} from "/src/components/Icons.jsx";

import "./persona-studio.css";
import {HighlightBox} from "/src/components/TextDiff.jsx";
import {openCharacterViewer} from "./page/characterViewer.js";
import {appendText} from "/src/inject-message.js";

compileSchema(schema);

const editorIcons = {
	'st|preset': 'ri-equalizer-line',
	'st|char': 'ri-user-heart-line',
	'st|lorebook': 'ri-book-open-line',
};

const definition = {
	'st|preset': [
		"预设",
		["prompts", "regexps"],
	],
	'st|char': [
		"角色",
		["creator", "creatorNotes", "tags", "systemPrompt", "description", "personality", "scenario", "dialogueExamples", "greetings", "lorebook", "autoMessages"]
	],
	'st|lorebook': [
		"世界书",
		["pages"]
	]
};

const INST = debugSymbol("CharacterInstance");

//region createSchemaEditColumn
function showOverwriteConfirm(item, typeStr, callback) {
	if (item._dirty) {
		openModal({
			title: `${typeStr} ${JSON.stringify(item.name)} 已修改`,
			message: "点击确定丢弃修改，或取消并自行保存。",
			onConfirm: callback,
		})
	} else {
		callback();
	}
}

const storeOptions = {persist: true,};

/**
 *
 * @param {string} typeId - ID st|preset
 * @param {Function} editorConstructor
 * @param {Object} defaultValue
 * @return {[
 *     element: import("unconscious").Renderable,
 *     items: import("unconscious").Reactive<(Object & AiChat.IDBKVList)[]>,
 *     item: import("unconscious").Reactive<Object & AiChat.IDBKVList>,
 *     openEditor: function(string): void,
 *     loadItems: function(): void
 * ]}
 */
function createSchemaEditColumn(typeId, editorConstructor, defaultValue = {}) {
	/** @type {import("unconscious").Reactive<AiChat.IDBKVList[]>} */
	const items = $state([]);
	/** @type {import("unconscious").Reactive<IDBKVList>} */
	const selectedItem = $store(typeId, undefined, storeOptions);
	if (typeId !== 'st|preset' && !selectedItem._dirty) selectedItem.value = undefined;

	let handle;

	const doSave = async (name) => {
		delete selectedItem._dirty;
		let data = unconscious(selectedItem);

		if (!isIDB) {
			const cache = await kvListGet(typeId, name).catch(PROMISE_CATCH);
			if (cache) {
				// 这样就能用上 diff 了
				data[DIFF_SNAPSHOT] = cache[DIFF_SNAPSHOT];
			} else {
				delete data[DIFF_SNAPSHOT];
			}
		}

		return kvListSet(data, typeId, name, true).then(() => {
			dropdown.setSelection(name);
		}, e => {
			selectedItem._dirty = '*';
		});
	};
	const doExport = async data => {
		const {_dirty, ...value} = await data;
		value.type = typeId;
		let filename = definition[typeId][0] + ' ' + value.name;
		if (_dirty) filename += " (已修改)";

		downloadFile(new File([JSON.stringify(value)], filename + ".json", {lastModified: value.time}));
	};

	const openEditor = () => {
		if (handle) return;

		let element = editorConstructor(selectedItem);
		const chi = element.firstElementChild;
		chi.append(
			<button className={"ri- btn primary"} disabled={() => !selectedItem._dirty} onClick={() => {
				if (typeId === "st|char") return doSave(selectedItem.name);

				openModal({
					type: "input",
					title: "输入" + typeStr + "名称 【当前："+selectedItem.name+"】",
					placeholder: "重命名就在这填新名字，否则直接确认",
					onConfirm(name) {
						name ||= selectedItem.name;
						if (!name) return false;
						doSave(name);
					}
				})
			}} title="保存"><Icon_save/></button>,
			<button className="ri-download-line ghost" title="导出" onClick={() => doExport(unconscious(selectedItem))}/>
		);

		handle = openWindow({
			id: "panel-" + typeId,
			icon: <i className={editorIcons[typeId]} />,
			title: () => unconscious(selectedItem)?.name || "unknown",
			dock: "right",
			width: 400,
			element,
			actions: chi
		});

		const _off = EVENT_BUS.onoff(['closeWindow', handle.id], () => {
			_off();

			handle = null;
			const classList = editBtn.classList;
			classList.remove("primary");
			classList.add("ghost");
		});

		const classList = editBtn.classList;
		classList.remove("ghost");
		classList.add("primary");
	};
	const _closePanel = () => {
		if (handle) closeWindow(handle);
	};

	const typeStr = definition[typeId][0];

	let loaded;
	const loadItems = () => {
		if (loaded) return DONE;
		loaded = true;
		return kvListGetKeys(typeId, items);
	};

	const dropdown = <Dropdown
		items={items}
		lazy={loadItems}
		selection={$computed(() => (selectedItem._dirty || "") + (selectedItem.name || ""))}
		actions={() => <button className="ri-download-line" title="导出" />}
		add={(name) => {
			showOverwriteConfirm(selectedItem, typeStr, () => {
				openModal({
					type: "input",
					title: "输入新" + typeStr + "名",
					value: name,
					onConfirm(name) {
						if (!name) return false;
						const obj = cloneState(defaultValue);
						obj.name = name;
						selectedItem.value = obj;
						dropdown.setSelection(name);
						openEditor();
					},
					onCancel() {
						_closePanel();
						setTimeout(() => {
							selectedItem.value = undefined;
							dropdown.setSelection(null);
						}, 170);
					}
				})
			});
		}}
		onChanged={(type, name, e) => {
			if (type === 'd') {
				kvListDel(typeId, name);
			} else {
				if (e.target.className === 'ri-download-line') {
					e.stopPropagation();
					doExport(kvListGet(typeId, name));
					return;
				}

				showOverwriteConfirm(selectedItem, typeStr, () => kvListGet(typeId, name).then(value => {
					selectedItem.value = cloneState(value);
					delete selectedItem._dirty;
					$update(selectedItem);
					dropdown.setSelection(name);
				}));
			}
		}}/>;

	const editBtn = <button className={"ri-edit-2-line btn ghost"} onClick={openEditor}
		disabled={() => !unconscious(selectedItem)} title="编辑"
		onContextMenu.prevent={e => {
			const key = typeId+":"+selectedItem.name;
			let skipNext;
			openJsonEditor(key, (w) => {
				const data = $state();
				const syncToEditor = () => {
					if (skipNext) {
						skipNext = false;
						return;
					}

					const {name, type, time, _dirty, ...rest} = unconscious(selectedItem);
					data.value = rest;
				};

				$watch(selectedItem, syncToEditor);
				$cleanup(w.element, () => $unwatch(selectedItem, syncToEditor))

				const apply = (obj) => {
					obj.name = selectedItem.name;
					obj.type = selectedItem.type;
					markDirty(obj);
					selectedItem.value = obj;
					skipNext = true;
				};

				return [data, apply];
			});
		}}>
		<span className={"tooltip"}>{auxMainlyTouch ? "长按" : "右击"}编辑 JSON</span>
	</button>;

	return [
		<div className={"choice-scroll"}>{dropdown}{editBtn}</div>,
		items,
		selectedItem,
		(name) => {
			showOverwriteConfirm(selectedItem, typeStr, () => kvListGet(typeId, name).then(value => {
				selectedItem.value = value;
				delete selectedItem._dirty;
				$update(selectedItem);
				openEditor();
				dropdown.setSelection(name);
			}));
		},
		loadItems
	];
}

//endregion

const [presetBar, presetList, currentPreset, _ignored2, loadPresetList] = createSchemaEditColumn("st|preset", _PresetEditor, {
	prompts: [
		{
			name: "系统提示",
			enabled: true,
			role: "system",
			content: `Write {{char}}'s next reply in a fictional chat between {{char}} and {{user}}.`,
		},
		{
			name: "默认模板",
			enabled: true,
			role: "system",
			content: `

{{worldInfoBefore}}

---

用户 {{user}} 信息：

{{personaDescription}}

角色 {{char}} 信息：

{{description}}

{{personality}}

{{scenario}}

---

{{worldInfoAfter}}

---

{{dialogueExamples}}`,
		},
		{
			name: "对话历史",
			enabled: true,
			role: "system",
			content: "chatHistory",
			attr: "marker"
		}
	]
});
const [charBar, characterList, currentCharacter, openCharacterEditor, loadCharacterList] = createSchemaEditColumn("st|char", _CharacterEditor);
const [lorebookBar, lorebookList, currentLorebook, _ignored1, loadLorebookList] = createSchemaEditColumn("st|lorebook", _LorebookEditor);

export const _viewer_openCharacterEditor = openCharacterEditor;
export const _viewer_characterList = characterList;
export const _viewer_loadCharacterList = loadCharacterList;

//region 从角色卡新建对话
charBar.prepend(
	<button className={"ri- btn ghost"} onClick={async () => {
		openWindow({
			id: "charViewer",
			// 两张层叠的卡片，中间点缀四角星芒，突出收藏和管理的感觉。
			icon: <svg width="1em" height="1em" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
				<path d="M5 18H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
				<rect x="7" y="7" width="15" height="15" rx="3" fill="none" stroke="currentColor" stroke-width="2"/>
				<path d="M14.5 9.5Q15 14 19.5 14.5Q15 15 14.5 19.5Q14 15 9.5 14.5Q14 14 14.5 9.5Z"/>
			</svg>,
			title: "橘色卡管理器",
			element: openCharacterViewer
		});
	}} title="橘色卡管理器">
		<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor">
			<rect x="3" y="3" width="18" height="18" rx="2" stroke-width="2"/>
			<line x1="14" y1="3" x2="14" y2="21" stroke-width="2"/>
			<rect x="6" y="6" width="5.5" height="7" rx="1" fill="#f97316" stroke="none"/>
			<line x1="6" y1="16" x2="11" y2="16" stroke-width="1.5" stroke-linecap="round"/>
		</svg>
	</button>,

	<button className={"ri-book-open-line btn ghost"} disabled={() => {
		const chr = unconscious(currentCharacter);
		return !chr?.name || !unconscious(characterList).find(item => item.name === chr.name);
	}} onClick={() => {
		exportForCV_createConversation(unconscious(currentCharacter));
	}} title="以选中角色开始故事"><span className="tooltip">以选中角色开始故事</span></button>
);

/**
 * 从角色新建对话
 * @param {AiChat.DnD.MyCharacter} char
 * @return {Promise<void>}
 */
export async function exportForCV_createConversation(char) {
	const conv = {
		title: "[Char] " + char.name,
		time: Date.now(),
	};
	const messages = [
		{
			role: "st|char",
			content: {
				name: char.name,
				// ""为嵌入世界书（若存在）保留
				lorebookNames: [""],
				greeting: 0
			}
		}
	];

	if (config.temporaryChat) {
		conv.temporary = true;
		conv.id = "temporary-"+conv.time;
		conv.title += ' (临时)';
	}

	await importConversationData(conv, messages, true);
	await loadRPConversation(conv, messages, true);
	await switchToConversation(conv);

	showToast("已创建 " + char.name + " 的新对话", "ok");
}

//endregion

createTab("character", "角色", "ri-user-heart-line");
GLOBAL_SETTINGS.filter((item) => item._id === "import").forEach((item) => {
	if (!Array.isArray(item._tab)) {
		item._tab = [item._tab || "general", "character"];
	} else {
		item._tab.push("character");
	}
});
GLOBAL_SETTINGS.push(
	{
		id: "nickname",
		name: "你的名字",
		title: "可在角色卡中覆盖",
		type: "input",
		placeholder: DEFAULT_USER_NAME,
		_tab: "character"
	},
	{
		id: "st_userdesc",
		name: "自我介绍",
		type: "textbox",
		placeholder: "[user]\n{{user}}是一个35岁的男性提夫林程序员，正在担心被深水城的雾雨魔法店裁员\n\nOutput in 简体中文 regardless of prompt language.\n\n[char]",
		_tab: "character"
	},
	{
		id: "st_lorebookImp",
		name: "世界书实现",
		type: "radio",
		required: true,
		_tab: "character",
		choices: {
			"正则": false,
			"工具": "tool",
			"文件系统": "fs"
		}
	},
	{
		name: "预设/补全配置",
		title: "【当前预设】是一个保存在本地的副本，修改后立即生效！",
		_tab: "character",
		type: "element",
		element: presetBar
	},
	{
		name: "角色",
		title: "角色和世界书修改后需要保存才能生效！",
		_tab: "character",
		type: "element",
		element: charBar
	},
	{
		name: "世界书",
		_tab: "character",
		type: "element",
		element: lorebookBar
	},
	{
		id: "st_postProcess",
		name: "提示词后处理",
		title: "现代LLM普遍规范: 0-1条系统消息在开头，末尾0-1条助手消息。\n建议选择【合并同角色消息】\n但提示构造由预设完全控制，靠后处理兜底可能产生怪异行为",
		type: "radio",
		required: true,
		_tab: "character",
		choices: {
			"无": 0,
			"单系统消息": 1,
			"合并同角色消息": 2,
			"交替对话": 3
		}
	},
	{
		id: "st_removeLastUserMessage",
		name: "从 chatHistory 中移除最后一条用户消息 (酒馆默认：否)",
		title: "使用 {{lastUserMessage}} 引用最后一条用户消息",
		type: "radio",
		required: true,
		_tab: "character",
		choices: {
			"是": true,
			"否": false,
		},
		default: false,
	},
);

onLoad(() => {
	EVENT_BUS.on(['kvs', 'st|lorebook'], async (name, event) => {
		/** @type {AiChat.DnD.MyChatRuntimeData} */
		const instance = selectedConversation[INST];
		if (!instance) return;

		const books = instance.lorebooks;
		for (let i = 0; i < books.length; i++){
			let book = books[i];
			if (book?.name === name) {
				books[i] = event[2] === 'del' ? null : await kvListGet('st|lorebook', name);
				delete instance.lbCache;
				$update(updateMessageUI);
				break;
			}
		}
	});
	EVENT_BUS.on(['kvs', 'st|char'], async (name, event) => {
		/** @type {AiChat.DnD.MyChatRuntimeData} */
		const instance = selectedConversation[INST];
		if (!instance) return;

		const charname = messages[0].content.name;
		if (!charname) return;

		if (name === charname) {
			instance.character = event[2] === 'del' ? null : await kvListGet('st|char', name);
			$update(updateMessageUI);
		}
	});

	EVENT_BUS.on(['createAgent', 'character'], (conv, path, messages, data) => {
		messages.unshift({
			role: "st|char",
			content: {
				name: data.character,
				lorebookNames: [""],
				greeting: 0
			}
		});
		return loadRPConversation(conv, messages);
	});
})

//region 工具调用世界书 实验性

const FetchLorebookCache = debugSymbol("FetchLorebookCache");
/** @type {AiChat.FunctionTool} */
const FetchLorebook = {
	name: "FetchLorebook",
	description: "获取世界书条目的详细内容。当对话中提到世界书中有定义的地点、人物、物品、规则、历史等概念时调用。只在需要补充背景知识时使用，不要频繁调用。",
	parameters: {
		type: "object",
		properties: {
			name: {
				type: "string",
				enum: []
			}
		},
		required: ["name"]
	},

	script({name}, ctx, conv) {
		return conv[INST].lbCache.toolVals.get(name);
	},
	title(tc, ctx) {
		const name = getToolParameters(ctx, tc).name;
		return `读取世界书：${name}`
	}
};

const RP_TOOLSET_ID = 'rp:imp';
registerToolset(RP_TOOLSET_ID, null, [FetchLorebook], {
	systemPrompt(conv, tools) {
		const lbCache = conv[INST].lbCache;

		let tool = lbCache[FetchLorebookCache];
		if (!tool) {
			const par = structuredClone(FetchLorebook.parameters);
			par.properties.name.enum = [...lbCache.toolVals.keys()];

			lbCache[FetchLorebookCache] = tool = {
				type: "function",
				function: {
					name: FetchLorebook.name,
					description: FetchLorebook.description,
					parameters: par
				}
			};
		}

		conv.tools?.delete(FetchLorebook.name);
		tools.push(tool);
	}
});
//endregion

const FIRST_LOAD = debugSymbol("CharacterFirstLoad");
/**
 * 对话从数据库加载/切换到回调
 * @param {AiChat.Conversation} conv
 * @param {AiChat.Message[]} messages
 * @param {boolean} [isLoadFromDB]
 */
const loadRPConversation = (conv, messages, isLoadFromDB) => {
	/** @type {AiChat.DnD.MyCharConversation} */
	const charInstance = messages[0];
	const isCharacterCard = charInstance?.role === "st|char";
	if (!isCharacterCard) return;

	const data = charInstance.content;
	let {
		name,
		presetName,
		lorebookNames = [],
	} = data;
	data.lorebookNames = lorebookNames;

	const lorebookSize = lorebookNames.length;
	const readyObj = $state({
		activatedLorebookItems: $state([]),
		lorebooks: $state(Array(lorebookSize))
	});

	const promises = [kvListGet("st|char", name).then(item => {
		readyObj.character = item;
	}, PROMISE_CATCH)];
	if (presetName) promises.push(kvListGet("st|preset", presetName).then(item => {
		readyObj.preset = item;
	}, PROMISE_CATCH));

	if (lorebookSize) {
		for (let i = 0; i < lorebookSize; i++) {
			const j = i;
			const lorebookName = lorebookNames[i];
			if (lorebookName !== "") {
				promises.push(kvListGet("st|lorebook", lorebookName).then(item => {
					readyObj.lorebooks[j] = item;
				}));
			}
		}
	}

	return Promise.all(promises).finally(() => {
		conv[INST] = charInstance[INST] = readyObj;
		const character = readyObj.character;
		charInstance.time = character?.time;
		if (isLoadFromDB && character?.greetings?.length) {
			messages.splice(1, 0, {
				id: -1, // 不保存到数据库
				role: "st|greeting",
				content: charInstance
			});
		}
		if (isLoadFromDB) conv[FIRST_LOAD] = true;
	})
};
onConversationSwitchTo((conv, message) => {
	return !conv[FIRST_LOAD] && loadRPConversation(conv, message);
});
onConversationSwitchOut((conv) => {
	delete conv[FIRST_LOAD];
});
onConversationLoaded((conv, path, messages) => loadRPConversation(conv, messages, true));

//region 数据导入
/**
 *
 * @param {string} typeId
 * @param {Object} json
 * @param {File} imageBlob
 * @return {Promise<true>}
 */
function importObject(typeId, json, imageBlob) {
	const [typeStr, names] = definition[typeId];
	const cloned = cloneNamed(json, ["name", "time", ...names]);
	if (imageBlob) cloned.image = imageBlob;

	return kvListSet(cloned, typeId).then(() => {
		showToast(typeStr+" "+json.name+" 导入成功", 'ok');
		return true;
	});
}

const checkJSON = (json, batch, fileName, imageBlob) => {
	// 把 \r 去掉
	json = normalizeCRLF(json);

	if (json.spec === "chara_card_v3" || json.spec === "chara_card_v2") {
		json = convertSTCharacter(json);
		return importObject("st|char", json, imageBlob);
	} else if (json.prompts && json.prompt_order) {
		json = convertSTPreset(json, fileName, (err) => showToast(err, "error", 0));
		return importObject("st|preset", json, imageBlob);
	} else if (json.entries) {
		json = convertSTLorebook(json, fileName);
		return importObject("st|lorebook", json, imageBlob);
	}

	if (definition[json.type]) {
		const [typeStr, names] = definition[json.type];
		const obj = cloneNamed(json, ["name", "type", "time", ...names]);

		const error = validateAndShowError(obj, schema.$defs[json.type]);
		if (error) {
			showToast("格式校验失败\n"+error, 'error', 10000);
			return;
		}
		return importObject(json.type, obj, imageBlob);
	}
};

const imageLoader = async (file, batch) => {
	const imageData = new Uint8Array(await file.arrayBuffer());
	const im = await parseImageMeta(imageData, { text: true, strip: true });
	if (!im) return;
	let obj;
	if (im.type === 'jpeg') obj = JSON.parse(im.comments.join(""));
	else if (im.type === 'png') obj = im.texts;
	const chara = obj?.chara;
	if (!chara) return;

	const data = typeof chara === 'object' ? chara : JSON.parse(chara[0] === '{' ? chara : base64DecodeToString(chara));

	file = new File([im.strip], file.name, file);

	const result = checkJSON(data, batch, file.name, file);
	if (result) return await result;
};

registerDataImportHandler("application/json", checkJSON);
registerDataImportHandler("image/png", imageLoader);
registerDataImportHandler("image/jpeg", imageLoader);
//endregion
//region UI组件
MessageRoles["st|char"] = {
	name: "角色",
	preprocess(self, messages, conv) {
		const {
			/** @type {AiChat.DnD.MyCharacter} */
			character: char,
			/** @type {AiChat.DnD.MyLorebook[]} */
			lorebooks,
			/** @type {AiChat.DnD.MyPreset} */
			preset = unconscious(currentPreset)
		} = self[INST];

		const lorebookCaches = self[INST].lbCache ??= {};

		/** @type {AiChat.DnD.MyLorebookPage[]} */
		let pages = lorebookCaches.pages, constantPages = lorebookCaches.constant;

		if (!pages) {
			lorebookCaches.pages = pages = [];
			lorebookCaches.constant = constantPages = [];
			for (let lorebook of lorebooks) {
				if (lorebook) {
					lorebook.pages.forEach(page => {
						if (!page.enabled || !page.content) return;
						if (page.constant) constantPages.push(page);
						else pages.push(page);
					})
				}
			}
		}

		const lorebookImplType = pages.length && config.st_lorebookImp;

		const {tools, activatedModules} = conv;
		if (lorebookImplType === 'tool') {
			let keywords = lorebookCaches.toolKeys;
			if (!keywords) {
				lorebookCaches.toolKeys = keywords = [];

				const lorebookToolContent = new Map;
				lorebookCaches.toolVals = lorebookToolContent;

				for (let page of pages) {
					const name = page.name;
					if (lorebookToolContent.has(name)) throw `世界书 ${name} 重复了`;
					lorebookToolContent.set(name, page.content);
					keywords.push(" - "+name+": "+page.triggers.join(","));
				}
			}

			if (!activatedModules) conv.activatedModules = new Set([RP_TOOLSET_ID]);
			else activatedModules.add(RP_TOOLSET_ID);
		} else {
			tools?.delete(FetchLorebook.name);
			activatedModules?.delete(RP_TOOLSET_ID);
		}
		if (lorebookImplType === 'fs') {
			let vfs = lorebookCaches.vfs;
			if (!vfs) {
				const map = new NestedMap();

				for (let lorebook of lorebooks) {
					if (lorebook) {
						const keys = new Map;
						lorebook.pages.forEach(page => {
							let counter = keys.get(page.name) || 0;
							map.set([".", lorebook.name, page.name+(counter?"_"+counter:"")+".md"], {
								read() {
									return page.content;
								},
							});
							keys.set(page.name, counter+1);
						})
					}
				}

				lorebookCaches.vfs = vfs = {};
				createFileSystemAsync(vfs, createVirtualFileSystem(map));
			}

			(conv.mnt ??= {}).lorebook = vfs;
		} else {
			delete conv.mnt?.lorebook;
		}

		const output = messages.map(m => ({...m}));

		// 宏环境
		const macro = createSimpleMacroContext(char);

		//region 插入消息
		if (char.autoMessages?.length) {
			for (let {enabled, depth, content} of char.autoMessages) {
				if (!enabled) continue;

				const msg = output[output.length - 1 - depth];
				if (msg && (depth !== 0 || msg.role === "user")) appendText("\n\n"+applyMacro(content, macro), msg);
			}
		}
		//endregion
		//region 处理世界书
		let worldInfoBefore = '', worldInfoAfter = '';

		let depthTargets;
		/**
		 * @param {OpenAI.Role} role
		 * @param {number} depth
		 * @return {OpenAI.Message}
		 */
		const findDepthTarget = (role, depth) => {
			if (!depthTargets) {
				depthTargets = new Map;
				for (let i = output.length - 1; i >= 0; i--) {
					const o = output[i];
					for (const key of ["", o.role]) {
						const list = depthTargets.get(key);
						if (list) list.push(o);
						else depthTargets.set(key, [o]);
					}
				}
			}

			return depthTargets.get(role || "")?.[depth - 1];
		};

		const insertBook = book => {
			const content = "\n\n"+applyMacro(book.content, macro);
			if (book.position === "worldInfoBefore") worldInfoBefore += content;
			else if (book.position === "worldInfoAfter") worldInfoAfter += content;
			else {
				const target = findDepthTarget(book.role, book.depth);
				if (target) appendText(content, target);
				else worldInfoAfter += content;
			}
		};
		constantPages.forEach(insertBook);

		if (lorebookImplType) {
			if ('fs' === lorebookImplType) {
				worldInfoBefore += "\n\n<lorebook>\n世界书条目在 `~/lorebook/` 中\n先 Glob 拿到文件名（=简介），后续需要时，再用 Read、Grep 读</lorebook>";
			} else { // tool
				worldInfoBefore += "\n\n<lorebook>\n当前可通过 FetchLorebook 查阅的世界书条目（名称: 关键词）：\n"+lorebookCaches.toolKeys.join("\n")+"\n对话涉及上述地点、人物、物品、规则时调用工具通过名称获取详情\n</lorebook>";
			}
		} else {
			/** @type {LorebookMatcher} */
			const matcher = lorebookCaches.matcher || (lorebookCaches.matcher = new LorebookMatcher(pages));
			const activeBooks = matcher.match(output);
			activeBooks.forEach(insertBook);
			self[INST].activatedLorebookItems.value = activeBooks.map(k => k.name);
		}
		//endregion
		if (preset?.prompts?.length) {
			macro.worldInfoBefore = worldInfoBefore;
			macro.worldInfoAfter = worldInfoAfter;

			return applyPreset(preset, macro, output, conv);
		} else {
			let prefix = '';
			const hasSystemMessage = output[0].role === "system";
			if (hasSystemMessage) prefix = applyMacro(output[0].content, macro)+"\n\n";

			const content = prefix + makeStory(macro, worldInfoBefore, worldInfoAfter);
			if (hasSystemMessage) {
				output[0].content = content;
			} else {
				output.unshift({
					role: "system",
					content
				})
			}
		}

		return output;
	},
	/**
	 *
	 * @param {AiChat.DnD.MyCharConversation} self
	 * @param chunks
	 * @param index
	 */
	renderContent(self, chunks, index) {
		const {
			/** @type {AiChat.DnD.MyCharacter} */
			character: char,
			/** @type {AiChat.DnD.MyLorebook[]} */
			lorebooks,
			/** @type {AiChat.DnD.MyPreset} */
			preset,
			/** @type {import("unconscious").Reactive<string[]>} */
			activatedLorebookItems
		} = self[INST];

		if (!char) {
			chunks.push({
				type: "error",
				title: "找不到角色 "+self.content.name
			});
			return;
		}

		const number = self.content.lorebookNames.indexOf("");
		if (number >= 0 && char.lorebook?.length) {
			lorebooks[number] = {
				name: "角色卡内置",
				pages: char.lorebook
			}
		}

		let head =  "<p><b style='font-size:24px'>"+char.name+" </b>";
		if (char.creator) head += "<span>by " + char.creator+"</span>";
		head += '</p>';

		const creatorNotes = char.creatorNotes;
		const NOTE_MAX_LENGTH = 1000;
		if (creatorNotes) {
			if (creatorNotes.length < NOTE_MAX_LENGTH) {
				head += '\n\n'+creatorNotes;
			}
		}

		chunks.push({
			type: "md",
			text: head,
			show: true
		});

		if (creatorNotes?.length >= NOTE_MAX_LENGTH) {
			chunks.push({
				type: "md",
				title: "作者的话 ("+creatorNotes.length+"字符)",
				text: creatorNotes
			});
		}

		const defaultSystemPrompt = makeStory({...char, ...createSimpleMacroContext(char)}, "\n\n<worldInfoBefore>", "\n\n<worldInfoAfter>");
		chunks.push({
			type: "md",
			title: "原始提示词 ("+defaultSystemPrompt.length+"字符)",
			text: defaultSystemPrompt
		});

		// 这里需要存放名字来提供用户友好的错误提示吗？
		// 或者我们可以直接用name做key？
		// 这个要 kvListGet(type, name); 走不了现在的 id 缓存
		// 反正覆盖不会导致ID变更，只有删除才会，用ID应该问题不大
		// 另外这个要搞成响应式的
		for (let i = 0; i < lorebooks.length; i++){
			let lorebook = lorebooks[i];
			if (lorebook?.pages == null) {
				if (self.content.lorebookNames[i] !== "") {
					chunks.push({
						type: "error",
						title: "找不到世界书 "+self.content.lorebookNames?.[i]
					});
				}
			} else {
				const {name, pages} = lorebook;
				chunks.push({
					type: "md",
					title: `世界书 (${name}) (${pages.length}项)`,
					content: <div className="lorebooks">{pages.map(_LorebookPage)}</div>
				});
			}
		}

		if (!preset && self.content.presetName) {
			chunks.push({
				type: "error",
				title: "找不到预设 "+self.content.presetName
			});
		}

		chunks.push({
			type: "html",
			// 必须写key=self才会调用下面的keyFunc
			key: self,
			id: "html1",
			html: () => StoryConfigPanel(self)
		});

		const len = $derived(activatedLorebookItems.length);
		chunks.push({
			type: "html",
			key: self,
			id: "html2",
			html: () => $computed(() => unconscious(len) ? (<details className="think">
					<summary className="-h"><span className="-status">已激活 {len} 个世界书条目</span></summary>
					<ul>{$foreach(activatedLorebookItems, item => <li>{item}</li>)}</ul>
				</details>) : undefined
			)
		});
	},
	keyFunc(chunk) {
		if (chunk.type === "html") {
			return chunk.id;
		}
	}
};

MessageRoles["st|greeting"] = {
	name: "开场白",
	role: 'assistant',
	/**
	 * @param {AiChat.DnD.MyCharConversation} card
	 * @param output
	 */
	compose({content: card}, output) {
		const char = card[INST].character;
		output.push({
			role: "assistant",
			content: applyMacro(char.greetings[card.content.greeting], createSimpleMacroContext(char))
		});
	},
	/**
	 * @param {AiChat.DnD.MyGreeting} self
	 * @param chunks
	 */
	renderContent(self, chunks) {
		const card = self.content;
		if (!card[INST]) {
			console.trace("no inst???");
			return
		}
		const char = card[INST].character;
		const greetings = char.greetings;

		let index = card.content.greeting;
		if (!greetings[index]) card.content.greeting = index = 0;

		chunks.push({
			key: self,
			type: "text",
			text: applyMacro(greetings[index], createSimpleMacroContext(char))
		});
		if (greetings.length > 1) {
			chunks.push({
				key: self,
				type: "branch",
				current: index,
				total: greetings.length,
				callback(choice) {
					card.content.greeting = choice;
					markMessageDirty(card);
					$update(updateMessageUI);
				}
			})
		}
	},
	keyFunc(chunk) {
		return [chunk, chunk.key.content.greeting];
	}
};

MessageRoles["assistant"] = {
	renderContent(message, chunks, index, isEditing, messages, defaultRenderContent) {
		defaultRenderContent(message, chunks, message.content);

		const isRP = messages[0]?.[INST];
		if (!isRP || isEditing(message)) return;

		const preset = isRP.preset || unconscious(currentPreset);
		if (!preset) return;

		for (let i = chunks.length - 1; i >= 0; i--) {
			const chunk = chunks[i];
			if (chunk.type === "text") {
				chunk.rpHook = (chunk.rpHook || 0) + 1;
				const text = applyRenderReplace(preset, chunk.text, messages.length - 1 - index);
				if (text !== chunk.text && /<style[\s>]/i.test(text)) {
					chunks[i] = {
						type: "html",
						key: chunk.key,
						rpHook: chunk.rpHook,
						html() {
							const host = <div className="md" />;
							// FIXME 样式隔离：旧 ST 前端替换的样式表只作用于当前文本块。
							renderMarkdownToElement(host/* host.attachShadow({mode: "open"}) */, text, {
								allowedTags: new Set([...HTMLTagWhitelist, "style"]),
								conversation: unconscious(selectedConversation)
							});
							return host;
						}
					};
				} else {
					chunk.text = text;
				}
				break;
			}
		}
	},
	keyFunc(chunk, keys) {
		if (chunk.rpHook) keys.push(chunk.rpHook);
	}
};

/**
 *
 * @param {AiChat.DnD.MyCharConversation} self
 * @return {JSX.Element}
 */
const StoryConfigPanel = self => {
	const selectedLorebooks = $state(self.content.lorebookNames);
	const selectedPreset = $state(self.content.presetName);

	const update = () => {
		delete self[INST].lbCache;
		markMessageDirty(self);
		$update(updateMessageUI);
	};

	$watch(selectedPreset, () => {
		const name = selectedPreset.value;
		kvListGet("st|preset", name).then(item => {
			self.content.presetName = name;
			self[INST].preset = item;
			update();
		});
	}, false);

	$watch(selectedLorebooks, () => {
		const nameArr = selectedLorebooks.value;
		const valueArr = Array(nameArr.length);
		self[INST].lorebooks.value = valueArr;

		const promises = [];

		for (let i = 0; i < nameArr.length; i++){
			const j = i;
			promises.push(kvListGet("st|lorebook", nameArr[i]).then(item => {
				valueArr[j] = item;
			}));
		}

		Promise.all(promises).then(update);
	}, false);

	loadLorebookList();
	loadPresetList();
	return <div className={"rp_tags"}>
		<LorebookList items={lorebookList} selection={selectedLorebooks} />
		<PresetList items={presetList} selection={selectedPreset} />
	</div>;
};

/**
 * @param {AiChat.DnD.MyLorebookPage} item
 * @return {JSX.Element}
 */
const _LorebookPage = item => {
	let {name, enabled, comment, content, regex, constant, recursion, triggers, window, position, depth} = item;
	const badges = [];

	if (position === "depth") badges.push("深度"+depth);
	else badges.push(position === "worldInfoAfter" ? "角色定义后" : "角色定义前");

	if (window === 0) badges.push("永久激活");
	if (regex) badges.push("正则");

	if (constant) badges.push("常驻");
	else if (recursion) badges.push("递归");

	if (!enabled) badges.push("禁用");

	const el = <details className="lorebook" onToggle.once={() => {
		const filename = analyze(content);
		appendChildren(el, <>
			<dl className="lr-list">
				{comment && <>
					<dt>注释</dt>
					<dd>{comment}</dd>
				</>}
				{!constant && <>
					<dt>触发词</dt>
					<dd className="chips">{triggers.map(s => <span className="chip">{String(s)}</span>)}</dd>
				</>}
				<dt>格式</dt>
				<dd>{filename} (启发式)</dd>
			</dl>

			<HighlightBox code={content} filename={filename}/>
		</>);
	}}>
		<summary className="row">
			<span className="title">{name || comment || triggers.map(JSON.stringify).join(" | ") || "无标题"}</span>
			<span className="spacer" />
			<span className="badges">{badges.map(b => <span>{b}</span>)}</span>
		</summary>
	</details>;
	return el;
};

const XML_RE = /<(\/?)([A-Za-z_]{1,100}[\w.:-]*)((?:"[^"]*"|'[^']*'|[^"'>])*?)(\/?)>/gm;
const YML_RE = /^-?\s*\S[^#:{}\[\]|>%@*]*: /gm;
const MD_RE = /^(?:```|~~~)|^#{1,6}\s+\S|^>\s?|^\|.*\|$|^(?:-{3,}|\*{3,}|_{3,})\s*$|!?\[[^\]]*\]\([^)\s]*\)|\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`/gm;

function score(text, re) {
	re.lastIndex = 0;
	let score = 0;
	let m;
	while ((m = re.exec(text)) !== null && score++ < 1000);
	return score;
}

function analyze(text) {
	const xml = score(text, XML_RE);
	const yml = score(text, YML_RE);
	const md = score(text, MD_RE);

	let type = '.txt';
	let best = 0;

	if (xml >= 5 && xml > best) { type = '.xml'; best = xml; }
	if (yml >= 5 && yml > best) { type = '.yml'; best = yml; }
	if (md >= 0 && md > best) { type = '.md'; best = md; }

	return type;
}
//endregion