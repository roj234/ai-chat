import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';

globalThis.__DISABLE_LOG_TEST__ = true;

test('Responses 中途重连在 DONE 前收到一次结束帧和用量，完成后快照一致', async t => {
	const id = 'resp_resume_test';
	const usage = {input_tokens: 10, output_tokens: 3, input_tokens_details: {cached_tokens: 7}};
	const events = [
		{type: 'response.created', response: {id}},
		{type: 'response.output_text.delta', delta: 'hello'},
		{type: 'response.completed', response: {usage, tool_usage: {calls: 1}}},
	];
	globalThis.IS_ANDROID_BUILD = false;
	t.mock.method(globalThis, 'fetch', async () => new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(''), {headers: {'Content-Type': 'text/event-stream'}}));
	const {responsesProxyHandler} = await import('../backend/api-proxy/api-proxy-responses.js');
	const {registerResumeRoutes} = await import('../backend/api-proxy/api-proxy-resume.js');
	let resume;
	registerResumeRoutes({post(path, handler) { if (path === '/resume/:id') resume = handler; }});
	function subscribe() {
		const frames = [];
		const res = Object.assign(new EventEmitter(), {
			writeHead() {},
			write(s) { frames.push(JSON.parse(s.slice(6))); },
			end(s) { frames.push(s.trim()); },
		});
		resume({params: {id}, req: {headers: {accept: 'text/event-stream'}}, res});
		return frames;
	}
	let frames;
	const res = Object.assign(new EventEmitter(), {
		writeHead() {},
		write() {
			this.closed = true;
			this.emit('close');
			frames = subscribe();
		},
	});
	await responsesProxyHandler({stream: true, messages: [{role: 'user', content: 'hi'}]}, {url: 'https://example.invalid/', authorization: 'test'}, null, {res});
	assert.equal(frames.at(-1), 'data: [DONE]');
	assert.equal(frames.filter(f => f.usage).length, 1);
	const final = frames.at(-2);
	assert.equal(final.choices[0].finish_reason, 'stop');
	assert.equal(final.usage.prompt_tokens_details.cached_tokens, 7);
	assert.deepEqual(final.tool_usage, {calls: 1});
	assert.deepEqual(subscribe()[0].usage, final.usage);
});
