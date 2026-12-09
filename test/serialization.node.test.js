import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeObjects, serializeJSON} from '../src/utils/serialization.js';
import {clearToasts, toasts} from './node/stubs/layer.mjs';

test('并发附件共用一条提示，下一批重新显示', async () => {
	clearToasts();
	for (let batch = 1; batch <= 2; batch++) {
		const json = serializeJSON([new File(['a'], 'a'), new File(['b'], 'b')]);
		assert.equal(toasts.length, batch);
		assert.ok(!toasts.at(-1).closed);
		assert.deepEqual(JSON.parse(await json), ['a', 'b'].map(name => ({$: 'BlobH', hash: name, name})));
		assert.ok(toasts.at(-1).closed);
	}
});

test('导出和导入保留集合、正则和大整数', async () => {
	const value = {map: new Map([['a', 1]]), set: new Set([1, 2]), pattern: /a\/b/gi, big: 2n ** 63n};
	assert.deepEqual(await decodeObjects(JSON.parse(await serializeJSON(value))), value);
});

test('KV 列表嵌套附件使用 ZIP 中的二进制内容恢复', async () => {
	const entries = new Map();
	const zip = {fileCount: () => entries.size, add: (name, bytes) => entries.set(name, bytes)};
	const file = new File(['附件正文'], 'note.txt', {type: 'text/plain'});
	const json = await serializeJSON([{meta: {file}}], 0, zip);
	const item = await decodeObjects(JSON.parse(json)[0], {get: async key => entries.get(key)});
	assert.equal(item.meta.file.name, file.name);
	assert.equal(item.meta.file.type, file.type);
	assert.equal(await item.meta.file.text(), '附件正文');
});
