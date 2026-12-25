import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.IS_ANDROID_BUILD = false;
const {default: Legacy, __legacy_projectContent} = await import('../src/protocols/openai-legacy.js');
const OpenAILegacy = Legacy;

const {createResponseWriter} = await import('../src/protocols/common.js');
const {STREAM_SIGNAL} = await import('../src/states.js');

function setup(text = '', config = {}) {
	const message = {content: [{type: 'text', text}]};
	const log = {provider: 'test'};
	let time = 1000, tokens, commits = 0;
	const noop = () => {};
	const progress = {};
	const writer = createResponseWriter(message, {progress, refresh: noop, clock: {}});
	const parser = OpenAILegacy(message, {mode: 'chat', ...config}, log, writer, {
		progressKind: {}, progressValue: {}, now: () => time,
		previousTime: noop, refresh: noop, append: noop, sample: noop,
		commit: () => commits++, usage: n => tokens = n
	});
	return {message, log, parser, progress, finish() {parser.flush(); writer.end(true); parser.finish();}, get tokens() {return tokens;}, get commits() {return commits;},
		push(delta) {
			time += 100;
			parser.push({id: 'request', choices: [{delta}]});
		}};
}

test('Legacy: thinking, tool fragments, trailing usage', () => {
	const s = setup();
	s.push({reasoning_content: 'A'});
	s.push({content: 'B'});
	s.push({tool_calls: [{index: 0, id: 'call', function: {name: 'Read', arguments: '{'}}]});
	s.push({tool_calls: [{index: 0, function: {arguments: '}'}}]});
	s.parser.push({choices: [{finish_reason: 'tool_calls'}]});
	s.parser.push({choices: [], usage: {prompt_tokens: 2, total_tokens: 5}});
	s.parser.complete();
	assert.equal(s.log.finish_reason, 'tool_calls');
	assert.equal(Object.hasOwn(s.message, 'finish_reason'), false);
	s.finish();
	assert.equal(Number.isFinite(s.message.content.find(p => p.type === 'think')?.think.duration), true);
	assert.equal(s.message.content.at(-1).text, 'B');
	assert.equal(s.message.tool_calls[0].function.arguments, '{}');

	assert.equal(s.tokens, 5);
	assert.equal(s.log.output_tokens, 3);
});

test('Legacy: split closing tag and preserve repeated text after prefill', () => {
	const s = setup('', {parseThinkTag: true});
	s.push({content: '<think>A'});
	s.push({content: '</thi'});
	s.push({content: 'nk>\nB'});
	assert.equal(s.message.content.find(p => p.type === 'think')?.think.content, 'A');
	assert.equal(s.message.content.at(-1).text, 'B');
	// Delta 不声明回显时，不能凭相同前缀删掉合法的重复内容。
	const p = setup('哈');
	p.push({content: '哈！'});
	assert.equal(p.message.content[0].text, '哈哈！');
});

test('Legacy: interrupted structured reasoning keeps details, drops temporary text', () => {
	const s = setup();
	s.push({reasoning_details: [{index: 0, type: 'reasoning.text', text: 'A'}]});
	s.push({reasoning_details: [{index: 0, text: 'B'}]});
	assert.equal(s.message.content.find(p => p.type === 'think')?.think.content, 'AB');
	s.finish();
	assert.equal(s.message.content.find(p => p.type === 'think')?.think.start, undefined);
	assert.equal(s.message.content.find(p => p.type === 'think')?.think.content, 'AB');
	assert.equal(s.message.reasoning_details[0].text, 'AB');
});

test('writer: stable Markdown signal, interleaved thinking and independent tool handles', () => {
	const m = {content: ''};
	const writer = createResponseWriter(m, {progress: {}, refresh() {}, clock: {}});
	writer.text('A');
	const part = m.content[0], signal = part[STREAM_SIGNAL];
	writer.text('B');
	assert.equal(part[STREAM_SIGNAL], signal);
	assert.equal(signal.value, 1);
	assert.equal(part.text, 'AB');
	const a = writer.tool('a','Read'), b = writer.tool('b','Read');
	assert.equal(part[STREAM_SIGNAL], undefined);
	assert.equal(signal.value, 0);
	a.arg('{');
	writer.reasoning('C');
	const thinking = m.content.find(p => p.type === 'think').think[STREAM_SIGNAL];
	assert.equal(thinking.value, 1);
	b.args({x:1});
	a.arg('}');
	writer.reasoning('D');
	writer.text('E');
	assert.equal(thinking.value, 0);
	const last = m.content.at(-1)[STREAM_SIGNAL];
	writer.end(true); writer.end(true);
	assert.equal(last.value, 0);
	assert.deepEqual(m.content.map(p => p.type), ['text','tools','think','text']);
	assert.equal(m.content.find(p => p.type === 'think').think.content,'CD');
	assert.deepEqual(__legacy_projectContent(m.content), [ { type: 'text', text: 'AB' }, { type: 'text', text: 'E' } ]);
	assert.deepEqual(m.tool_calls.map(t => t.function.arguments), ['{}','{"x":1}']);
});

test('writer: count from zero when progress.len is cleared between deltas', () => {
	const progress = {};
	const writer = createResponseWriter({content: ''}, {progress, clock: {}});
	writer.text('abc');
	assert.equal(progress.len, 3);
	delete progress.len;
	writer.text('de');
	assert.equal(progress.len, 2);
	writer.end(true);
});

test('tool call is observable on its first delta, before request completion', () => {
	const snapshots = [];
	const message = {content: ''};
	const writer = createResponseWriter(message, {
		progress: {}, clock: {}, refresh() {
			snapshots.push(message.tool_calls?.map(c => ({id: c.id, name: c.function.name, args: c.function.arguments})));
		}
	});
	const parser = Legacy(message, {mode: 'chat'}, {}, writer, {
		progressKind: {value: 0}, progressValue: {}, previousTime() {}, cache() {}, refresh() {}, sample() {}, usage() {}
	});
	parser.push({id: 'r', model: 'm', choices: [{delta: {tool_calls: [{index: 0, id: 'c1', function: {name: 'Read', arguments: '{'}}]}}]});
	assert.equal(snapshots.at(-1)[0].id, 'c1');
	parser.push({choices: [{delta: {tool_calls: [{index: 0, function: {arguments: '}'}}]}}]});
	assert.equal(message.tool_calls[0].function.arguments, '{}');
	parser.flush(); writer.end(true); parser.finish();
});

test('Legacy: opening a manual thought immediately creates think, even if interrupted', () => {
	const s = setup('', {parseThinkTag: true});
	s.push({content: '<th'});
	s.push({content: 'ink>'});
	const think = s.message.content.find(p => p.type === 'think').think;
	assert.equal(think.format, 'mthink');
	assert.equal(think.content, '');
	s.finish();
	assert.equal(s.message.content.find(p => p.type === 'think').think.content, '');
});

test('Legacy: plain text streams immediately when probing is enabled', () => {
	const s = setup('', {parseThinkTag: true});
	s.push({content: '你好'});
	assert.equal(s.message.content.at(-1).text, '你好');
	s.push({content: '<think>示例</think>'});
	assert.equal(s.message.content.at(-1).text, '你好<think>示例</think>');
});
