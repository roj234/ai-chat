import test from 'node:test';
import assert from 'node:assert/strict';
import hljs from '../vendor/hljs/core.js';
import json5 from '../common/json5-highlight.js';
import {highlightStream} from '../src/markdown/highlightStream.js';

hljs.registerLanguage('json5', json5);
hljs.registerLanguage('block', h => ({contains: [h.C_BLOCK_COMMENT_MODE]}));
const text = rows => rows.map(row => row.map(t => t.text).join('')).join('\n');

test('JSON keeps incomplete keys and quoted punctuation pending', () => {
	const first = highlightStream('{"a" ', 'json');
	assert.equal(text(first.stable), '{');
	const next = highlightStream('"a" : "x,:}', 'json');
	assert.equal(text(next.stable), '"a" :');
	assert.equal(next.stable[0][0].className, 'hljs-attr');
	assert.equal(text(next.pending), ' "x,:}');
});

test('only commit newlines outside multiline scopes', () => {
	const code = 'a\n\n/* x\ny */ z';
	const partial = highlightStream(code, 'block');
	assert.equal(partial.length, 3);
	assert.equal(text(partial.stable), 'a\n\n');
	assert.equal(text(partial.pending), '/* x\ny */ z');
	const complete = highlightStream(code + '\n', 'block');
	assert.equal(complete.length, code.length + 1);
	assert.deepEqual(complete.pending, [[]]);
});

test('stream offsets survive split emoji and escaped characters', () => {
	const input = '{\n"🌲<>&": [1,-2],\n"b":true\n}';
	let pos = 0, committed = '';
	for (let i = 1; i <= input.length; i++) {
		const {stable, pending, length} = highlightStream(input.slice(pos, i), 'json');
		pos += length;
		committed += text(stable);
		assert.equal(committed + text(pending), input.slice(0, i).replace(/\r$/, '').replace(/\r\n?/g, '\n'));
	}
	assert.equal(pos, input.length);
});
