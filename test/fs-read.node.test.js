import test from 'node:test';
import assert from 'node:assert/strict';
import {createTextFileEditHelper, parseReadFooter} from '../common/fs-common.js';

function read(text, options) {
	return createTextFileEditHelper({
		absPath: path => path,
		mtime: () => 1,
		read: () => text
	}).read({path: 'sample', ...options});
}

test('Read preserves embedded footers, literal EOF and trailing whitespace', async () => {
	const text = 'EOF\x03\n[Read: lines 1-9 of 9]\n';
	const output = await read(text);
	assert.equal(output, text + '\x03\n[Read: lines 1-3 of 3]');
	assert.equal(parseReadFooter(output).content, text);
	assert.equal(await read(text, {noTruncate: true}), text);
	assert.equal(parseReadFooter('old\x03EOF\ntotalLines: 1'), undefined);
});

test('Read reports actual ranges, including clipped requests and empty text', async () => {
	assert.equal(await read('a\nb\nc', {offset: -2, limit: 1, format: 'lineNumber'}), '2\x1fb\x03\n[Read: lines 2-2 of 3]');
	assert.equal(await read('a', {offset: -50, limit: 50}), 'a\x03\n[Read: lines 1-1 of 1]');
	assert.equal(parseReadFooter(await read('')).content, '');
	assert.equal(await read('a', {offset: 2}), '\x03\n[Read: 0 lines of 1; offset 2 out of range]');
});

test('Read identifies the first omitted line even if nothing fits', async () => {
	assert.deepEqual(parseReadFooter(await read('a\nbbb', {maxChars: 2})), {
		content: 'a', first: 1, last: 1, total: 2, warning: 'truncated by maxChars at line 2 (3 chars)'
	});
	assert.equal(await read('bbb', {maxChars: 2}), '\x03\n[Read: 0 lines of 1; truncated by maxChars at line 1 (3 chars)]');
});
