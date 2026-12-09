import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {getRPMLimit} from '../backend/api-proxy/rate-limiter.js';
import {VectorDB} from '../backend/rag/VectorDB.js';
import {TopK} from '../backend/rag/TopK.js';
import {registerMessageRoutes} from '../backend/routes/messages.js';
import {registerSearchRoutes} from '../backend/routes/search.js';
import {decompressMessage} from '../backend/utils/compression.js';

function database(t) {
	const db = new DatabaseSync(':memory:');
	t.after(() => db.close());
	db.exec(`CREATE TABLE conversations(id INTEGER PRIMARY KEY, title, time, meta, data);
		CREATE TABLE messages(id INTEGER PRIMARY KEY, owner, content, time, data);`);
	return db;
}

test('RPM/TPM：部分过期、全部过期、重复结算和迟到的回调', t => {
	let now = 0;
	t.mock.method(Date, 'now', () => now);
	const l = getRPMLimit({});
	const a = l.rpm(2);
	assert.ok(l.tpm(100, a, 80));
	assert.ok(l.tpm(100, a, 70));
	now = 1000;
	assert.ok(l.tpm(100, l.rpm(2), 30));
	assert.equal(l.rpm(2), false);
	now = 60000;
	const b = l.rpm(2);
	assert.equal(l.tpm(100, b, 71), false);
	assert.ok(l.tpm(100, b, 70));
	assert.equal(l.tpm(Infinity, a, 90), false);
	now = 120000;
	assert.ok(l.tpm(100, l.rpm(2), 100));
});

test('TopK 插入、满容量替换和相等分数', () => {
	const top = new TopK(3, (a,b) => a-b);
	for (const v of [4,2,8,5,1,2,10]) top.add(v);
	assert.deepEqual(top.toArray(), [1,2,2]);
});

test('向量：原地更新、改名、目标冲突、空槽复用和重启', async t => {
	const dir = await mkdtemp(join(tmpdir(), 'aint-vector-'));
	const file = join(dir, 'vectors.db');
	let db = new VectorDB(file, 2);
	t.after(async () => { await db.close(); await rm(dir, {recursive:true}); });
	await db.upsert('a', [0,1]);
	await db.upsert('a', [1,0]);
	await db.rename('a', 'b');
	await db.rename('missing', 'b');
	assert.ok(db.index.has('b'));
	await db.upsert('c', [0,1]);
	await db.rename('b','c');
	await db.upsert('d', [1,1]);
	assert.equal(await db.delete('d'), true);
	await db.close();
	assert.equal((await stat(file)).size, 2 * db.recordSize);
	db = new VectorDB(file, 2);
	await db.ready;
	assert.deepEqual([...db.index.keys()], ['c']);
	assert.deepEqual([...db.index.get('c').vector], [1,0]);
});

test('串行依赖失败不挂起或沿用旧 ID；多模态消息不污染同步数据', async t => {
	const ctx = {db: database(t)};
	const batch = {};
	registerMessageRoutes(batch);
	const owner = await batch['conversation/upsert']({title:'test'}, ctx);
	const msg = {role:'user', content:[{type:'text', text:'hello', extra:42}], reasoning_details:[{id:'rs_12345678'}]};
	const original = structuredClone(msg);
	const id = await batch['message/upsert'](msg, ctx);
	assert.equal(ctx._messageId, id);
	assert.deepEqual(msg, original);
	const row = ctx.db.prepare('SELECT data FROM messages WHERE id=?').get(id);
	assert.equal(decompressMessage(row.data).content[0].type, 'row');
	assert.deepEqual(batch.messages(owner, ctx)[0].content, original.content);
	assert.ok((await batch['conversation/upsert']({id:999}, ctx)).error);
	assert.equal((await batch['message/upsert'](msg, ctx)).error, 'missing owner');
	assert.equal(ctx._messageId, undefined);
});

test('关键词不加载向量库，语义查询等待尾批且不超过八路并发', async t => {
	const db = database(t);
	let search;
	registerSearchRoutes({get: (_, handler) => search = handler});
	const ctx = {db, params:{userId:'test'}, query:{keyword:'hello', mode:'keyword'}, send:status => assert.equal(status, 200)};
	await search({...ctx, get vectorDB(){throw Error('不应加载向量库')}});
	for (let i = 0; i < 11; i++) db.exec("INSERT INTO messages(content) VALUES ('hello')");
	let pending = 0, done = 0, queried = false;
	ctx.query.mode = 'semantic';
	ctx.vectorDB = {size:0, async set() {
		assert.ok(++pending <= 8);
		await new Promise(resolve => setImmediate(resolve));
		pending--; done++;
	}, async query() {assert.equal(done, 11); queried = true; return [];}};
	await search(ctx);
	assert.ok(queried);
});

test('删除或快速替换后，迟到的 Embedding 不得覆盖新结果', async t => {
	const dir = await mkdtemp(join(tmpdir(), 'aint-pending-'));
	const db = new VectorDB(join(dir, 'vectors.db'), 2);
	t.after(async () => { await db.close(); await rm(dir, {recursive:true}); });
	await db.ready;
	const replies = [];
	t.mock.method(globalThis, 'fetch', () => new Promise(resolve => replies.push(embedding =>
		resolve({ok:true, json:async () => ({data:[{embedding}]})}))));
	const first = db.set('a', 'first');
	await db.delete('a');
	const second = db.set('a', 'second');
	await Promise.resolve();
	replies[0]([1,0]);
	await first;
	assert.equal(db.size, 0);
	replies[1]([0,1]);
	await second;
	assert.deepEqual([...db.index.get('a').vector], [0,1]);
});
