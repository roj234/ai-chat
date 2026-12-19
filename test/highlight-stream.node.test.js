import test from 'node:test';
import assert from 'node:assert/strict';
import {hl_legacy_split, hljs} from '../src/markdown/hl-backend-hljs.js';
import {createJson5Highlighter} from '../src/markdown/hl-backend-json5.js';

hljs.registerLanguage('block', h => ({contains: [h.C_BLOCK_COMMENT_MODE]}));
const text = rows => rows.map(row => row.map(t => t.text).join('')).join('\n');

test('JSON5 recognizes split keys and keeps quoted punctuation in strings', () => {
	const tokens = [];
	const lexer = createJson5Highlighter({token: (text, type) => tokens.push([text, type])});
	lexer.write('{"a');
	lexer.write('" : "x,:}');
	assert.deepEqual(tokens.filter(([, type]) => type === 'attr').map(([t]) => t).join(''), '"a"');
	assert.deepEqual(tokens.at(-1), ['"x,:}', 'string']);
});

test('only commit newlines outside multiline scopes', () => {
	const code = 'a\n\n/* x\ny */ z';
	const partial = hl_legacy_split(code, 'block');
	assert.equal(partial.length, 3);
	assert.equal(text(partial.stable), 'a\n\n');
	assert.equal(text(partial.pending), '/* x\ny */ z');
	const complete = hl_legacy_split(code + '\n', 'block');
	assert.equal(complete.length, code.length + 1);
	assert.deepEqual(complete.pending, [[]]);
});

test('stream offsets survive split emoji and escaped characters', () => {
	const input = '{\n"🌲<>&": [1,-2],\n"b":true\n}';
	let committed = '';
	const append = text => { committed += text; };
	const lexer = createJson5Highlighter({token: append, line: append});
	for (let i = 0; i < input.length; i++) {
		lexer.write(input[i]);
		assert.equal(committed + lexer.pending, input.slice(0, i + 1));
	}
	lexer.end();
	assert.equal(committed, input);
});
