import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';

test('角色卡按名称分页，只解压当前页；搜索先过滤再分页', async t => {
	const db = new DatabaseSync(':memory:');
	t.after(() => db.close());
	db.exec('CREATE TABLE kvs(type TEXT, name TEXT, data BLOB, PRIMARY KEY(type,name)) WITHOUT ROWID');
	const insert = db.prepare('INSERT INTO kvs VALUES (?,?,?)');
	for (const name of ['d', 'b', 'c', 'a']) insert.run('st|char', name, Buffer.from(JSON.stringify({tags: ['b','d'].includes(name) ? ['NPC'] : []})));
	insert.run('other', 'e', Buffer.from('invalid'));
	let reads = 0;
	globalThis.AiChatAPI = {decompressGeneric(data) { reads++; return JSON.parse(Buffer.from(data).toString()); }};
	const {default: register} = await import('../backend/plugins/characterViewer/main.js');
	delete globalThis.AiChatAPI;
	let list;
	register({push() {}, pop() {}, get(_, fn) { list = fn; }});
	function page(page, search) {
		reads = 0;
		let result;
		list({db, query: {page, limit: 1, search}, send(status, {total, data}) {
			assert.equal(status, 200);
			result = [total, data.map(c => c.name), reads];
		}});
		return result;
	}
	assert.deepEqual(page(2), [4, ['b'], 1]);
	assert.deepEqual(page(5), [4, [], 0]);
	assert.deepEqual(page(2, 'npc'), [2, ['d'], 4]);
});
