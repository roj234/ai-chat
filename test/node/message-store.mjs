// 模拟 remoteDB 的存储边界。快照不共享客户端引用，只有 304 才复用 raw。
import {patch} from '@roj234/shared/objects';
import {getImmediateMessages} from '../../src/database.js';

export const store = {};
export function reset(contents) {
	store.conv = {id: 1, time: 1, title: 'test'};
	store.rows = contents.map((content, i) => ({id: i + 1, role: 'user', content}));
	store.next = contents.length + 1;
	store.reads = [];
}

export async function getMessages(conv) {
	const cached = getImmediateMessages(conv, true);
	const hit = cached && conv.time === store.conv.time;
	store.reads.push(hit ? 304 : 200);
	// 与 remoteDB._copyConversationData 一样，保留 Symbol 缓存。
	for (const key of Object.keys(conv)) if (key !== 'ready') delete conv[key];
	Object.assign(conv, structuredClone(store.conv));
	return hit ? cached : structuredClone(store.rows);
}

export async function upsertConversation(diff) {
	const {id, ...changes} = structuredClone(diff);
	store.conv = patch(store.conv, changes);
	store.conv.id = id;
	return id;
}

export async function upsertMessage(diff) {
	const {owner, id, ...changes} = structuredClone(diff);
	if (id == null) {
		const next = store.next++;
		store.rows.push({...changes, id: next});
		return next;
	}
	const i = store.rows.findIndex(m => m.id === id);
	if (i < 0) throw Error('更新不存在的消息 ' + id);
	store.rows[i] = {...patch(store.rows[i], changes), id};
	return id;
}

export async function deleteMessage(id) {
	store.rows = store.rows.filter(m => m.id !== id);
}
