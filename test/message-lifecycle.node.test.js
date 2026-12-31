import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {BRANCH_MANAGER, messages as ui} from './node/stubs/states.mjs';
import {clearToasts, toasts} from './node/stubs/layer.mjs';

// 仅在本测试文件的模块图中绕过 register.mjs 的 database.js 桩。
// database 和 BranchManager 的循环引用必须指向同一份生产模块。
const dbURL = new URL('../src/database.js', import.meta.url).href;
const adapter = new URL('./node/message-store.mjs', import.meta.url).href;
const hooks = registerHooks({
	resolve(specifier, ctx, next) {
		if (specifier.startsWith('.') && new URL(specifier, ctx.parentURL).href === dbURL)
			return {url: dbURL, shortCircuit: true, format: 'module'};
		if (ctx.parentURL === dbURL && ['./database/remoteDB.js', './database/indexedDB.js'].includes(specifier))
			return {url: adapter, shortCircuit: true, format: 'module'};
		return next(specifier, ctx);
	},
	load(url, ctx, next) {
		const result = next(url, ctx);
		if (url !== dbURL) return result;
		return {...result, source: `const DB_MODE = 'remote';\n${result.source}`};
	}
});
const {fetchMessages, getImmediateMessages, getMessages, updateConversation} = await import('../src/database.js');
const {enableBranches} = await import('../src/utils/BranchManager.js');
const {store, reset} = await import('./node/message-store.mjs');
hooks.deregister();

const contents = a => a.map(m => m.content);
const message = content => ({role: 'user', content});

async function open(initial = ['A', 'B', 'C']) {
	clearToasts();
	reset(initial);
	const conv = {id: 1};
	ui.value = await fetchMessages(conv);
	assert.deepEqual(store.reads, [200]);
	return conv;
}

async function save(conv) {
	await updateConversation(conv, ui.value);
	assert.deepEqual(toasts, [], '保存不能静默失败');
	assert.deepEqual(contents(store.rows), contents(ui.value));
	assert.deepEqual(store.rows.map(m => m.id), ui.value.map(m => m.id));
}

async function reload(conv, status) {
	const before = store.reads.length;
	ui.value = await fetchMessages(conv);
	assert.deepEqual(store.reads.slice(before), [status]);
}

function check(conv, expected) {
	const raw = getImmediateMessages(conv, true);
	const bm = raw[BRANCH_MANAGER];
	assert.ok(ui.value === getImmediateMessages(conv), 'UI 与 getImmediateMessages 持有不同数组');
	assert.ok(ui.value === (bm ?? raw), 'UI 绕过了管理器');
	assert.deepEqual(contents(ui.value), expected);
	assert.equal(raw.length, expected.length + Number(!!bm));
	if (bm) {
		assert.ok(bm.raw === raw && bm.owner === conv);
		assert.equal(raw[0].id, -5);
		for (let i = 0; i < bm.length; i++) assert.strictEqual(bm[i], raw[i + 1]);
	}
	if (conv.bm_leaf != null) assert.equal(conv.bm_leaf, expected.length);
	assert.deepEqual(toasts, []);
}

for (const mode of ['普通数组', '管理器', '降级后']) {
	test(`线性消息：${mode} 保存后 304 必须返回原可见数组`, async () => {
		const conv = await open();
		if (mode !== '普通数组') enableBranches(conv);
		if (mode === '降级后') {
			ui.value.splice(2, 1);
			assert.ok(conv.bm_leaf == null);
		}
		const old = ui.value;
		const raw = getImmediateMessages(conv, true);
		await save(conv);
		assert.strictEqual(await getMessages(conv), old);
		assert.deepEqual(store.reads, [200]);
		await reload(conv, 304);
		assert.strictEqual(getImmediateMessages(conv, true), raw);
		assert.ok(ui.value === old, '304 复用了 raw 却丢失了可见路径');
		check(conv, contents(store.rows));
	});
}

test('线性消息：降级 → 304 → 追加，缓存读者也应看到新消息', async () => {
	const conv = await open();
	enableBranches(conv);
	ui.value.pop();
	await save(conv);
	await reload(conv, 304);
	ui.value.push(message('D'));
	assert.deepEqual(contents(await getMessages(conv)), ['A', 'B', 'D']);
	await save(conv);
	const fresh = {id: 1};
	await reload(fresh, 200);
	check(fresh, ['A', 'B', 'D']);
});

test('线性消息：清空、保存、冷启动后可重新启用管理器并追加', async () => {
	const conv = await open();
	enableBranches(conv);
	ui.value.splice(0);
	await save(conv);
	const fresh = {id: 1};
	await reload(fresh, 200);
	check(fresh, []);
	enableBranches(fresh);
	ui.value.push(message('D'));
	check(fresh, ['D']);
	await save(fresh);
});

test('线性消息：末尾 splice 插入虚拟消息后仍可见，pop 只撤销该消息', async () => {
	const conv = await open(['A']);
	enableBranches(conv);
	const temp = {...message('生成中'), id: -3};
	ui.value.splice(ui.value.length, 0, temp);
	check(conv, ['A', '生成中']);
	assert.strictEqual(ui.value.pop(), temp);
	check(conv, ['A']);
});

// 命令记录包含实参；重载前先提交，参考数组在保存、热重载、冷启动时均不变。
async function replay(commands) {
	let conv = await open(['A']);
	const model = ['A'];
	const trace = [];
	for (const cmd of commands) {
		trace.push(cmd);
		const [op, a, b] = cmd;
		try {
			switch (op) {
				case 'enable': enableBranches(conv); break;
				case 'push': assert.equal(ui.value.push(message(a)), model.push(a)); break;
				case 'pop': assert.equal(ui.value.pop()?.content, model.pop()); break;
				case 'splice': assert.deepEqual(contents(ui.value.splice(a, b)), model.splice(a, b)); break;
				case 'save': await save(conv); break;
				case 'hot': await save(conv); await reload(conv, 304); break;
				case 'cold': await save(conv); conv = {id: 1}; await reload(conv, 200); break;
				default: assert.fail(op);
			}
			check(conv, model);
		} catch (err) {
			throw new Error(`replay(${JSON.stringify(trace)}): ${err.message}`, {cause: err});
		}
	}
}

function* generate(seed, ops) {
	const pick = n => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n;
	for (let i = 0; i < 80; i++) {
		const op = ops[pick(ops.length)];
		yield op === 'push' ? [op, `msg${i}`] : op === 'splice' ? [op, pick(5) - 2, 1 + pick(4)] : [op];
	}
}

for (const managed of [false, true]) {
	test(`线性生命周期差分：${managed ? '含管理器' : '普通数组对照组'}`, async () => {
		const ops = ['push', 'push', 'push', 'pop', 'splice', 'save', 'hot', 'cold'];
		if (managed) ops.push('enable');
		for (let seed = 1; seed <= 20; seed++) await replay(generate(seed, ops));
	});
}
