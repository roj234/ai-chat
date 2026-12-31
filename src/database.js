import {$update, debugSymbol, unconscious} from 'unconscious';
import {
	BRANCH_MANAGER,
	config,
	conversations,
	EVENT_BUS,
	LOCKED,
	selectedConversation,
	updateConversationListUI,
	VID_ASSISTANT_GENERATING,
	VID_DATABASE_TRANSACTION
} from "./states.js";
import {deepEqual, delta, patch} from "@roj234/shared/objects";
import {cloneNamed, prettyError} from "./utils/utils.js";
import * as idb from "./database/indexedDB.js";
import * as remote from "./database/remoteDB.js";
import {showToast} from "./components/Layer.js";
import {enableBranches} from "./utils/BranchManager.js";


export const DIFF_SNAPSHOT = debugSymbol("State");
export const IdempotencyKeyForReplay = debugSymbol("MQ_KEY");
export const cloneState = obj => {
	if (isIDB) return obj;
	const copied = structuredClone(obj);
	copied[DIFF_SNAPSHOT] = obj[DIFF_SNAPSHOT];
	return copied;
}

const PENDING_UPDATE = debugSymbol("PendingUpdate");
const M_CACHE = debugSymbol("Messages");
const M_DIFF_SNAPSHOT = DIFF_SNAPSHOT;
const M_CLEAN = debugSymbol("Clean");

const initializeState = (conversation, _, messages) => {
	conversation[M_CACHE] = new WeakRef(messages);
	messages[M_DIFF_SNAPSHOT] = new Map;
};
EVENT_BUS.on('convNew', initializeState);

export const DONE = Promise.resolve();

const databaseError = err => {
	if (err.name !== 'network_error')
		showToast("数据库错误!\n"+prettyError(err)+"\n建议导出(备份)当前对话", 'error');
};

export const serialLock = (obj, callback) => {
	// 串行化
	let promise = obj[PENDING_UPDATE] || DONE;
	promise = promise.then(callback);
	promise.finally(() => {
		if (obj[PENDING_UPDATE] === promise)
			delete obj[PENDING_UPDATE];
	});
	return obj[PENDING_UPDATE] = promise;
};

export let remoteDBUrl = '';
export const setRemoteDBUrl = url => remoteDBUrl = url;

/**
 * 后端类型（本地/远程）在整个会话内是固定的；变化的只是远程地址（见 database/remoteDB.js）。
 * 因此这里保持 const，下游 200+ 个调用点无需改动。
 */
export const isIDB = DB_MODE === 'local' ? true : DB_MODE === 'remote' ? false : config.db_servers?.includes(':idb:');

const db = isIDB ? idb : remote;

export const {
	initialize,
	deleteDatabase,

	/**
	 * 列出所有会话，按创建时间降序
	 * @param {number=} lastTimestamp 304 时间戳
	 * @returns {Promise<Array<{id:number, title:string, time:number}>>}
	 */
	listConversations,
	searchMessages,

	/**
	 * 获取KV列表中的一项
	 * @param {string} type
	 * @param {string} name
	 * @returns {Promise<Object & AiChat.IDBKVList>}
	 */
	kvListGet,
	/**
	 * 读取KV列表的所有项
	 * @param {string | '*'} type
	 * @returns {Promise<(Object & AiChat.IDBKVList)[]>}
	 */
	kvListGetValues,

	/**
	 * 创建或更新KV列表的项目
	 * 由于事件派发顺序问题，必须把代码写在数据库驱动里面
	 * @param {Object & AiChat.IDBKVList} value
	 * @param {string=} type
	 * @param {string=} name
	 * @returns {Promise<void>}
	 */
	kvListSet,

	uploadBlob,
	getBlob,

	getBillingLog,
	listBillingLogs,
	/**
	 * @param {AiChat.BillingLog} log
	 * @return {Promise<void>}
	 */
	appendBillingLog
} = db;

/**
 * @param {AiChat.Message} message
 */
export const markMessageDirty = (message) => {
	delete message[M_CLEAN];
};

/**
 * 清除对话的脏标记
 * @param {AiChat.Conversation} conversation 对话
 * @param {number} id
 * @param {AiChat.Message} message
 */
export const clearMessageDirty = (conversation, id, message) => {
	/** @type {Map<number, AiChat.Message>} */
	const m = conversation[M_CACHE].deref()[M_DIFF_SNAPSHOT];
	if (message) {
		m.set(id, structuredClone(message));
		message[M_CLEAN] = true;
	} else {
		m.delete(id);
	}
}

/**
 * @template {Function} T
 * @param {T} fn
 * @return {T}
 */
const throttledPromise = (fn) => {
	const map = new Map();
	return (arg0) => {
		let promise = map.get(arg0);
		if (!promise) {
			promise = fn(arg0);
			map.set(arg0, promise);
			promise.finally(() => map.delete(arg0));
		}
		return promise;
	}
};

const fetchMessagesFromDB = throttledPromise(db.getMessages);

/**
 * 获取一个会话的消息
 * @param {AiChat.Conversation} conversation 对话
 * @returns {Promise<AiChat.Message[]>}
 */
export const getMessages = async (conversation) => getImmediateMessages(conversation) ?? fetchMessages(conversation);

/**
 * 获取一个会话的消息，仅缓存
 * @param {AiChat.Conversation} conversation 对话
 * @param {boolean} [raw]
 * @return {AiChat.Message[] | AiChat.BranchManager | null}
 */
export const getImmediateMessages = (conversation, raw) => {
	const arr = conversation[M_CACHE]?.deref();
	return raw || null == arr ? arr : arr[BRANCH_MANAGER] ?? arr;
};

/**
 * 获取消息的临时容器，这个容器在消息不被修改时是稳定的，可以用来缓存哈希之类的数据
 * @param {AiChat.Conversation} conversation
 * @param {number} messageId
 * @return {Object | void}
 */
export const getMessageContainer = (conversation, messageId) => {
	return conversation[M_CACHE].deref()[M_DIFF_SNAPSHOT]?.get(messageId);
}

/**
 * 获取一个会话的消息
 * @param {AiChat.Conversation} conversation 对话
 * @returns {Promise<AiChat.Message[]>}
 */
export const fetchMessages = throttledPromise(async conversation => {
	let messages = await fetchMessagesFromDB(conversation);
	conversation[DIFF_SNAPSHOT] = structuredClone(conversation);

	const isBranchConversation = conversation.bm_leaf != null;

	if (messages !== conversation[M_CACHE]?.deref()) {
		/** @type {Map<number, AiChat.Message>} */
		const m = new Map();

		messages[M_DIFF_SNAPSHOT] = m;
		conversation[M_CACHE] = new WeakRef(messages);

		for (let message of messages) {
			delete message.owner;
			m.set(message.id, structuredClone(message));
			message[M_CLEAN] = true;
		}

		// 最后一条消息恰巧是位于分支点的正在生成的消息
		if (conversation.resumeParent) {
			messages.push({
				role: "assistant",
				parent: conversation.resumeParent,
				id: VID_ASSISTANT_GENERATING
			});
		}

		if (isBranchConversation) {
			messages = enableBranches(conversation);
		}

		await EVENT_BUS.post(['convLoad'], conversation, messages);
	} else {
		return messages[BRANCH_MANAGER] ?? (
			isBranchConversation ? enableBranches(conversation) : messages
		);
	}

	return messages;
});

const DIFF_IGNORE_KEYS = new Set(["id", "ready"]);

/**
 * 更新会话
 * @param {AiChat.Conversation} conversation
 * @param {AiChat.Message[]|false=} messages
 * @param {boolean=} keepTime
 * @returns {Promise<void>}
 */
export const updateConversation = async (conversation, messages, keepTime) => {
	if (conversation.temporary) {
		if (undefined === conversation[M_CACHE]) conversation[M_CACHE] = { deref() { return messages; } };
		return;
	}
	if (conversation[LOCKED]) return;

	const msgs = unconscious(messages);
	return serialLock(conversation, () => updateConversation_(conversation, msgs, keepTime).catch(databaseError))
};

const omitReady = ({ ready, ...rest }) => rest;

/**
 * @param {AiChat.Conversation} conversation
 * @param {AiChat.Message[]|false=} messages
 * @param {boolean=} keepTime
 * @returns {Promise<*>}
 */
const updateConversation_ = async (conversation, messages, keepTime) => {
	let promises = [];
	let changed = (diff) => {
		changed = null;

		diff[IdempotencyKeyForReplay] = conversation;

		const prevState = conversation[DIFF_SNAPSHOT];
		conversation[DIFF_SNAPSHOT] = structuredClone(conversation);

		const updateAndThen = db.upsertConversation(diff).catch((err) => {
			conversation[DIFF_SNAPSHOT] = prevState;
			throw err;
		});
		promises.push(updateAndThen);
		return updateAndThen;
	};

	// 新对话
	if (!("id" in conversation)) {
		const rest = omitReady(conversation);
		conversation.id = null;
		const promise = changed(rest).then(id => {
			conversation.id = id;
			if (!keepTime && conversations.indexOf(conversation) < 0)
				conversations.unshift(conversation);
		}, err => {
			delete conversation.id;
			conversation[DIFF_SNAPSHOT] = {};
			throw err;
		});

		if (isIDB) await promise;
		// 后端事务会自动提取新增的id，前端不需要处理
	} else if (null == conversation[DIFF_SNAPSHOT]) {
		if (isIDB) conversation[DIFF_SNAPSHOT] = structuredClone(conversation);
		else {
			const copy = cloneNamed(conversation, ['title', 'meta', 'time']);
			conversation[DIFF_SNAPSHOT] = await db.getConversation(conversation);
			Object.assign(conversation, copy);
		}
	}

	if (messages) {
		const excepted = conversation[M_CACHE]?.deref();
		// actual
		messages = messages.raw ?? messages;

		if (undefined === excepted) {
			initializeState(conversation, 0, messages);
		} else {
			if (import.meta.env.DEV) {
				messages = messages.raw ?? messages;
				if (messages !== excepted) {
					console.trace(messages);
					showToast("传入的消息数组不正确，本次更新不触发保存", "error");
					return;
				}
			}
			messages = excepted;
		}

		/**
		 * @type {Map<number, AiChat.Message>}
		 */
		let messagesInDB = messages[M_DIFF_SNAPSHOT];

		/**
		 * @type {Map<number, AiChat.Message>}
		 */
		const messagesInMemory = new Map();

		let notified;

		for (let i = 0; i < messages.length; i++) {
			const message = messages[i];
			const id = message.id;
			if (id < 0) continue;

			let diff, oldSnapshot;
			if (id) {
				oldSnapshot = messagesInDB.get(id);
				messagesInDB.delete(id);

				if (!message[M_CLEAN]) {
					diff = isIDB ? !deepEqual(oldSnapshot, message, DIFF_IGNORE_KEYS) : delta(oldSnapshot, message, DIFF_IGNORE_KEYS);
				} else {
					if (import.meta.env.DEV && !notified) {
						const diff = delta(oldSnapshot, message, DIFF_IGNORE_KEYS);
						if (undefined !== diff) {
							showToast(`消息[${i}]缺少 markDirty`, "error");
							console.error(diff);
							notified = true;
						}
					}
				}
				if (!diff) {
					message[M_CLEAN] = true;
					messagesInMemory.set(id, oldSnapshot);
					continue;
				}
			} else {
				// 新消息防止重复入库
				message.id = VID_DATABASE_TRANSACTION;
			}

			if (!keepTime) conversation.time = Date.now();

			let snapshot = structuredClone(message);

			// 后面会写 owner 字段，浅拷贝
			if (typeof diff !== 'object') diff = {...snapshot};

			if (message.id > 0) diff.id = message.id;
			else {
				delete diff.id;
				diff[IdempotencyKeyForReplay] = message;
			}
			diff.owner = conversation.id;

			// 必须先设置再回滚，因为这是异步的，如果请求过程中有修改，后续会再调用一次updateConversation
			message[M_CLEAN] = true;

			promises.push(db.upsertMessage(diff).then((id) => {
				message.id = snapshot.id = id;
				messages[M_DIFF_SNAPSHOT].set(id, snapshot);
			}, (err) => {
				// 回滚
				delete message[M_CLEAN];
				if (message.id === VID_DATABASE_TRANSACTION) delete message.id;
				// disable diff on error
				else if (oldSnapshot !== undefined) messages[M_DIFF_SNAPSHOT].set(id, {});
				throw err;
			}));
		}

		if (messagesInDB.size) {
			if (!keepTime) conversation.time = Date.now();
			messagesInDB.forEach((value, id) => promises.push(db.deleteMessage(id/*, conversation*/).catch(err => {
				// 回滚
				messages[M_DIFF_SNAPSHOT].set(id, value);
				throw err;
			})));
		}

		messages[M_DIFF_SNAPSHOT] = messagesInMemory;
	}

	let convDiff;
	if (changed && (convDiff = isIDB ? (!deepEqual(conversation[DIFF_SNAPSHOT], conversation, DIFF_IGNORE_KEYS) && omitReady(conversation)) : delta(conversation[DIFF_SNAPSHOT], conversation, DIFF_IGNORE_KEYS))) {
		convDiff.id = conversation.id;
		delete convDiff.ready;
		changed(convDiff);
	}

	return Promise.all(promises);
};

/**
 * 删除会话及其所有消息
 * @param {AiChat.Conversation} conversation
 * @returns {Promise<void>}
 */
export const deleteConversation = conversation => {
	if (conversation.temporary) return DONE;
	conversation[LOCKED] = "DELETED"; // 忽略后续的数据库写入
	const id = conversation.id;
	return db.deleteConversation(id).then(() => EVENT_BUS.post(['convDel', id], conversation));
};

/**
 * 读取KV存储，并可选地保持 reactive 变量同步
 * @param {string} key
 * @param {import("unconscious").Reactive<any>=} val
 * @returns {Promise<any>}
 */
export const getKV = (key, val) => {
	let promise = db.getKV(key);
	if (val) promise.then(results => {
		EVENT_BUS.on(['kv', key], (value) => {val.value = value;});
		if (results != null) val.value = results;
	});
	return promise;
};

/**
 * 创建、更新或删除KV存储
 * @param {string} key
 * @param {Object & Partial<AiChat.IDBKVList>} value
 * @returns {Promise<void>}
 */
export const setKV = (key, value) => db.setKV(key, value).then(() => EVENT_BUS.post(['kv', key], value));

/**
 * 读取KV列表的keys，并可选地保持 reactive 列表同步
 * @param {string} type
 * @param {import("unconscious").Reactive<AiChat.IDBKVList[]>=} list
 * @returns {Promise<AiChat.IDBKVList[]>}
 */
export const kvListGetKeys = (type, list) => {
	let promise = db.kvListGetKeys(type);
	if (list) promise.then(results => {
		EVENT_BUS.on(['kvs', type], (name, path, meta) => {
			const raw = unconscious(list);
			const idx = raw.findIndex(item => item.name === name);
			if (path[2] === 'del') {
				if (idx < 0) return;
				raw.splice(idx, 1);
			} else if (idx < 0) {
				raw.push(patch({}, {name, meta}));
			} else {
				raw[idx].meta = patch(raw[idx].meta, meta);
			}
			$update(list);
		});
		list.value = results;
	});
	return promise;
};


/**
 * 删除KV列表一项
 * @param {string} type
 * @param {string} name
 * @returns {Promise<void>}
 */
export const kvListDel = (type, name) => db.kvListDel(type, name).then(() => EVENT_BUS.post(['kvs', type, 'del'], name));

/**
 *
 * @param {AiChat.Conversation} conv
 * @param {string} title
 * @param {boolean=} skipSync
 */
export const setConversationTitle = (conv, title, skipSync) => {
	conv.title = title;
	$update(updateConversationListUI);
	if (unconscious(selectedConversation) === conv) {
		$update(selectedConversation);
	}
	if (!skipSync) updateConversation(conv);
};

export const resolveDBRelativeURL = (url) => {
	if (url[0] === '@') {
		if (isIDB) {
			showToast("Could not resolve [" + url + "] in IndexedDB backend");
			return url;
		}

		try {
			const backendBase = new URL(remoteDBUrl, document.baseURI).toString();
			const baseDir = backendBase.split('/').slice(0, -3).join('/') + '/';
			url = new URL(url.slice(1), baseDir).toString();
		} catch {
		}
	}
	if (url.endsWith("/")) url = url.slice(0, -1);
	return url;
}