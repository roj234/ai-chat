import {config, conversations, EVENT_BUS, messages, selectedConversation} from "./states.js";
import {openMenu, showToast} from "./components/Layer.js";
import {deleteDatabase, getMessages, isIDB, kvListGetValues, kvListSet, updateConversation} from "./database.js";
import {downloadFile, prettyError} from "./utils/utils.js";
import {ZipReader, ZipWriter} from "@roj234/jszip/io";
import {$computed, $state, $update, unconscious} from "unconscious";
import {decodeObjects, serializeJSON} from "./utils/serialization.js";
import {GLOBAL_SETTINGS} from "./settings.js";
import {DI_settings} from "./hooks.js";
import {createJsonParser} from "@roj234/stream-json";
import {Icon_exportAll, Icon_exportChat, Icon_exportChats, Icon_exportProviders} from "./components/Icons.jsx";

const sleep = () => new Promise(resolve => setTimeout(resolve));

/**
 *
 * @param {Partial<AiChat.Conversation>} conv
 * @param {AiChat.Message[]} messages_
 * @param {boolean=false} batch
 * @return {Promise<AiChat.Conversation>}
 */
export const importConversationData = async (conv, messages_, batch) => {
	if (!conv.temporary) delete conv.id;
	else conversations.unshift(conv);

	if (!Number.isFinite(conv.time)) conv.time = Date.now();
	if (typeof conv.title !== "string") conv.title = "";

	if (messages_) {
		let lastWithTool;
		let j = 0;

		for (let i = 0; i < messages_.length;) {
			const msg = messages_[i];
			delete msg.id;
			if (msg.tool_calls) {
				lastWithTool = msg.tool_calls;
				j = 0;
			}

			if (msg.role === 'tool') {
				lastWithTool[j++].result = {
					success: true,
					content: msg.content
				};
				messages_.splice(i, 1);
			} else {
				if (msg.role === 'assistant') {
					if (msg.reasoning_content) {
						msg.think = {
							format: "rc",
							content: msg.reasoning_content,
						}
					} else if (msg.reasoning) {
						msg.think = {
							format: "r",
							content: msg.reasoning,
						}
					} else if (msg.reasoning_details) {
						msg.think = { format: "rd", };
					}
				}

				i++;
			}
		}
	}

	await updateConversation(conv, messages_, true);
	if (!batch) {
		conv.ready = true;
		selectedConversation.value = conv;
		messages.value = messages_;
	}
	return conv;
};

const loadBackupZip = async file => {
	const zipFile = await ZipReader(file);

	const data = parseInt(await zipFile.getText(APP_NAME));
	if (data !== 1 && data !== 2) {
		if (!confirm("导入的文件格式可能有误，是否继续？")) {
			return;
		}
	}

	const kvList = await zipFile.getText("kvList.json");
	if (kvList) {
		const promises = [];
		for (const item of JSON.parse(kvList)) {
			promises.push(decodeObjects(item, zipFile).then(() => kvListSet(item, item.type)));
		}
		await Promise.all(promises);
		showToast('导入了KV列表，可能需要刷新网页');
	}

	const message = $state("导入中");
	const close = showToast(message, '', 0);

	const new_convs = [];
	const promises = [];
	let size = 0;
	for (const [name] of zipFile.entries()) {
		if (name.startsWith("conversations/") && name.endsWith(".json")) {
			promises.push(zipFile.getText(name).then(async (text) => {
				if (size + text.length > 1048576) {
					await sleep();
					size = 0;
				}
				size += text.length;

				const jsonl = parseJSONLine(text);
				let conv, msg;
				await decodeObjects(jsonl, zipFile);
				if (jsonl.length > 1) {
					conv = jsonl.pop();
					msg = jsonl;
				} else {
					conv = jsonl[0];
					msg = conv.messages;
					delete conv.messages;
				}

				new_convs.push(await importConversationData(conv, msg, true));
			}).catch(e => {
				showToast(name+": 导入失败\n"+prettyError(e), 'error');
			}));
		}
	}
	await Promise.all(promises);

	if (new_convs.length) {
		conversations.unshift(...new_convs);
		conversations.sort((a, b) => b.time - a.time);
		message.value = "导入 "+new_convs.length+" 条对话";
	} else {
		message.value = "无对话数据";
	}
	setTimeout(close, 3000);

	const preset = await zipFile.getText("config.json");
	if (preset) {
		const data = JSON.parse(preset);
		await decodeObjects(data, null);
		Object.assign(unconscious(config), data);
		$update(config);
		DI_settings.sync();
		showToast('配置已导入');
	}
};

/**
 * @type {Record<string, (function(Object, boolean, string): Promise<void> | false)[]>}
 */
const dataImportHandlers = {};

/**
 *
 * @param {string | "application/json"} type
 * @param {function(jsonData: Object, batch: boolean, fileName: string): Promise<void> | false} callback
 */
export const registerDataImportHandler = (type, callback) => {
	const dataImportHandler = dataImportHandlers[type];
	if (dataImportHandler) dataImportHandler.push(callback);
	else dataImportHandlers[type] = [callback];
};

export const importConversation = async e => {
	const files = Array.from(e.target.files);
	e.target.value = '';

	loop:
	for (/** @type {File} */const file of files) {
		let obj = file;
		let err;
		try {
			let type = file.type;
			if (type.endsWith("/zip")) {
				await loadBackupZip(file, e);
				continue;
			} else if (/\.jsonl?$/i.test(file.name)) {
				const jsonl = parseJSONLine(await file.text());
				await decodeObjects(jsonl, null);
				if (jsonl.length > 1 && jsonl.at(-1).id === APP_NAME) {
					await importConversationData(jsonl.pop(), jsonl, files.length > 1);
					continue;
				} else {
					obj = jsonl[0];

					if (typeof obj.title === "string" && obj.messages?.length) {
						const { messages, ...rest } = obj;
						await importConversationData(rest, messages, files.length > 1);
						continue;
					}

					type = 'application/json'+(jsonl.length > 1 ? 'l' : '');
				}
			}

			for (let fn of dataImportHandlers[type] || []) {
				const promise = fn(obj, files.length > 1, file.name);
				if (promise && await promise)
					continue loop;
			}

			err = file.name+": 不支持的文件格式";
		} catch (e) {
			console.error(e);
			err = '导入失败: ' + prettyError(e);
		}
		showToast(err, 'error');

		if (files.length > 1) $update(conversations);
	}
};

/**
 *
 * @param {number} ignoreMessages
 * @param {AiChat.Conversation} [conv]
 * @return {Promise<void | AiChat.Conversation>}
 */
export const duplicateConversation = async (ignoreMessages, conv) => {
	conv ??= unconscious(selectedConversation);
	if (!conv?.ready) {
		showToast('无对话选中', 'error');
		return;
	}

	const copyConv = structuredClone(conv);
	copyConv.title += ' 另存 '+new Date().toISOString();

	let copyMessages;
	if (ignoreMessages) {
		copyMessages = [];
	} else {
		const messages1 = (await getMessages(conv)).filter(item => item.id >= 0 || item.role === 'fold');
		copyMessages = messages1.map(item => {
			if (item.role === 'fold') return { role: 'user', label: "上下文摘要 (可编辑)", content: structuredClone(item.content) };
			const p = structuredClone(item);
			delete p.parent;
			return p;
		});
	}

	delete copyConv.bm_leaf;

	await importConversationData(copyConv, copyMessages);

	showToast('已将当前对话另存为', 'ok');

	return copyConv;
};

/**
 * @param {number} type
 * @param {AiChat.Conversation} [conv]
 * @return {Promise<void>}
 */
export const exportConversation = async (type, conv) => {
	const zw = ZipWriter();
	await zw.add(APP_NAME, "2");

	if (type&1) {
		if (conv && type === 1) {
			const jsonData = await serializeToJSONLine(conv, zw);
			if (zw.fileCount() === 1) {
				downloadFile(new File([jsonData], conv.title?conv.title+".json":"", { type: "application/json" }), "json");
				return;
			}

			await zw.add("conversations/0.json", jsonData, {
				lastModified: conv.time,
				compression: true
			});
		} else {
			const successed = $state(0);
			const conversations1 = unconscious(conversations);
			let close = showToast($computed(() => '已导出 '+unconscious(successed)+'/'+conversations1.length+' 条数据…'), '', 0);

			const callbacks = [];
			for (let i = 0; i < conversations1.length; i++) {
				const conv = conversations1[i];
				const reversedIndex = conversations1.length - 1 - i;

				if (((i+1) & 15) === 0) await sleep();

				callbacks.push(serializeToJSONLine(conv, zw).then(text => {
					successed.value ++;
					return zw.add(`conversations/${reversedIndex}.json`, text, {
						lastModified: conv.time,
						compression: true
					});
				}));
			}

			await Promise.all(callbacks);
			close();
		}
	}
	if (type&2) {
		const compression = {compression: true};

		const copyConfig = unconscious(config);
		await zw.add("config.json", JSON.stringify(copyConfig), compression);

		const kvList = await kvListGetValues(type&4 ? "*" : "preset");
		const jsonData = await serializeJSON(kvList, 0, zw);

		await zw.add("kvList.json", jsonData, compression);
	}

	try {
		downloadFile(zw.finish(), "zip");
	} catch (e) {
		console.error(e);
		showToast('导出失败: ' + prettyError(e), 'error');
	}
};


const cleanMessages = messages => messages.map(({id, ...rest}) => id < 0 ? null : rest).filter(Boolean);

const serializeToJSONLine = async (conv, zw) => {
	const { id: _a, ready: _b, ...stripped } = conv;
	stripped.id = APP_NAME;
	const current = await getMessages(conv);
	const messages = cleanMessages(current.raw ?? current);

	let jsonData = await serializeJSON(stripped, 0, zw);
	for (const message of messages) {
		jsonData += '\n' + await serializeJSON(message, 0, zw);
	}
	return jsonData;
};

const parseJSONLine = (str) => {
	let conversation;
	let messages = [];

	const jp = createJsonParser((path, value, is_partial) => {
		if (!path.length) {
			if (!conversation) conversation = value;
			else messages.push(value);
		}
	}, {
		json5: true,
		jsonl: true
	});
	jp.write(str);
	jp.end();

	messages.push(conversation);
	return messages;
};

const delDb = () => deleteDatabase().then(() => {
	location.reload();
});

GLOBAL_SETTINGS.push(
	{
		type: "element",
		_tab: ["general", "data"],
		_id: "import",
		_order: -3,
		name: "导入对话、预设、备份等",
		element: <div className={"choice-scroll"}>
			<label className="btn ghost" tabIndex={0} role={"button"}>导入
				<input type="file" accept=".zip,.json,.jsonl,image/png,image/jpeg" style="display:none;" multiple onChange={importConversation}/>
			</label>
			<button className="btn ghost" onClick={ev => {
				const conv = unconscious(selectedConversation);
				/** @type {MenuItem[]} */
				const items = [
					{ icon: <Icon_exportChat />, label: "导出当前对话", disabled: !conv, act: () => exportConversation(1, conv) },
					{ icon: <Icon_exportChats />, label: "导出所有对话", act: () => exportConversation(1) },
					{ icon: <Icon_exportProviders />, label: "导出模型供应商", act: () => exportConversation(2) },
					{ icon: <Icon_exportAll />, label: "导出所有数据", act: () => exportConversation(7) },
				];
				EVENT_BUS.post(['getMenu', 'backup'], items);
				openMenu(ev, ev.target.closest(".filter"), items);
			}}>导出</button>
		</div>
	},
	{
		_id: "dd",
		type: "element",
		_tab: ["general"],
		_order: -1,
		element: <div className={"choice-scroll"}>
			<button className="btn ghost" onClick={ev => {
				const conv = unconscious(selectedConversation);
				/** @type {MenuItem[]} */
				const items = [
					{
						icon: "ri-database-2-line",
						label: "重建系统提示词",
						disabled: !conv,
						act: () => EVENT_BUS.post(['convCacheClear'], conv)
					},
				];

				if (isIDB) {
					items.push({ icon: "ri-delete-bin-line", label: "删除所有数据", danger: true, act: delDb });
				} else {
					items.push({ icon: "ri-collapse-vertical-line", label: "整理数据库", act: delDb });
				}

				EVENT_BUS.post(['getMenu', 'dev'], items);
				openMenu(ev, ev.target.closest(".filter"), items);
			}}>开发者选项</button>
		</div>
	},
);
