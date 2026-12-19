import test from 'node:test';
import assert from 'node:assert/strict';
import {createThinkTagParser} from '../src/protocols/think-tags.js';

function parse(chunks, resumeTag) {
	let body = '', thought;
	const parser = createThinkTagParser({
		text: s => body += s,
		reasoning: s => thought = (thought ?? '') + s,
		resumeTag
	});
	for (const chunk of chunks) parser.push(chunk);
	parser.flush();
	return [thought, body];
}

test('Think tags: chunk boundaries do not change output', () => {
	for (const [source, thought, body] of [
		['  <think>A</think>B', 'A', 'B'],
		['<thinking></thinking>\r\n  B', '', '  B'],
		['<thought>a<b</thought>\n\nB', 'a<b', '\nB'],
		['<reasoning>unfinished</rea', 'unfinished</rea', ''],
		['<th', undefined, '<th'],
		['<thread>text', undefined, '<thread>text']
	]) {
		for (let i = 0; i <= source.length; i++) {
			assert.deepEqual(parse([source.slice(0, i), source.slice(i)]), [thought, body]);
		}
		assert.deepEqual(parse([...source]), [thought, body]);
	}
});

test('Think tags: resume inside a manual thought', () => {
	assert.deepEqual(parse(['A</th', 'ink>B'], 'think'), ['A', 'B']);
});
