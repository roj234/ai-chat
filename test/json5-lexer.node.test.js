import test from 'node:test';
import assert from 'node:assert/strict';
import {createJson5Highlighter, highlightJson5, json5Rows} from '../src/markdown/hl-backend-json5.js';

function scan(chunks) {
	const parts = [];
	const lexer = createJson5Highlighter({
		token(text, type) {
			assert.ok(text && !/[\r\n]/.test(text));
			if (parts.length && parts.at(-1)[1] === type) parts.at(-1)[0] += text;
			else parts.push([text, type]);
		},
		line(eol) { parts.push([eol, 'eol']); }
	});
	let input = '';
	for (const chunk of chunks) {
		input += chunk;
		lexer.write(chunk);
		assert.equal(parts.map(p => p[0]).join('') + lexer.pending, input);
	}
	lexer.end();
	lexer.end();
	assert.equal(parts.map(p => p[0]).join(''), input);
	assert.throws(() => lexer.write('x'));
	return parts;
}

test('JSON5: 切开任意字符不改变颜色、换行或原文', () => {
	for (const code of [
		'{中文: [true, null, -Infinity, +NaN, false, -0xFa, .3E-4], 12: `ab\r\ncd`, $id: "🌲"}',
		"/*x\r\n**/ {foo:'a\\\'b\\xA0\\uabcd',//abc\r\n bar: {k: 1}}\r",
		'"long\\\n continuation" / /x /*open', 'a\r\nb\n\n', 'truefoo +\r-\n/','1e+', '"oops\\', 'abc123456789', '/\r', ''
	]) {
		const expected = scan([code]);
		assert.deepEqual(scan(code.split('')), expected);
		for (let i = 0; i <= code.length; i++) assert.deepEqual(scan([code.slice(0, i), '', code.slice(i)]), expected);
	}
});

test('JSON5: 预测键、嵌套值、注释和转义', () => {
	assert.deepEqual(scan(['{a:[-1e+3,true],/*ok*/"b":"x\\u00FF"}']), [
		['{','punctuation'], ['a','attr'], [':[','punctuation'], ['-1e+3','number'], [',','punctuation'],
		['true','literal'], ['],','punctuation'], ['/*ok*/','comment'], ['"b"','attr'], [':','punctuation'],
		['"x','string'], ['\\u00FF','escape'], ['"','string'], ['}','punctuation']
	]);
});

test('JSON5: 长字符串无需等待闭合，HTML 转义且 Token 行保持空行', () => {
	const code = '"' + 'x'.repeat(40000);
	let length = 0;
	const lexer = createJson5Highlighter({token(text) { length += text.length; }, line() {}});
	lexer.write(code);
	assert.equal(length, code.length);
	assert.equal(highlightJson5('"<x>&"'), '<span class="hljs-string">"&lt;x>&amp;"</span>');
	const gen = json5Rows(code + '"\r\n\n');
	let result;
	do result = gen.next(); while (!result.done);
	assert.deepEqual(result.value.value, [[{text: code + '"', className: 'hljs-string'}], [], []]);
});
