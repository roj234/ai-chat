import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';

globalThis.IS_ANDROID_BUILD = false;
globalThis.__DISABLE_LOG_TEST__ = true;
// fetch-utils captures fetch at import time. Keep upstream traffic inside this test file.
let upstream;
const original = globalThis.fetch;
globalThis.fetch = async () => upstream.shift();
const {registerSSEProxyRoutes} = await import('../backend/api-proxy/api-proxy-openai.js').finally(() => { globalThis.fetch = original; });
const {SSE_PROXY_BACKEND} = await import('../backend/config.js');
const routes = new Map();
registerSSEProxyRoutes({get() {}, delete() {}, post: (path, handler) => routes.set(path, handler)}, '.');

async function request(format, responses, {refs = true, stream = true} = {}) {
	upstream = responses;
	const messages = [{role: 'user', content: 'hello'}];
	if (refs) messages.unshift({role: 'cache_new', id: 'block'});
	const key = crypto.randomUUID();
	SSE_PROXY_BACKEND[key] = {format, url: 'https://example.invalid/', store: true};
	const output = [];
	const res = Object.assign(new EventEmitter(), {
		writeHead(status) { assert.equal(status, 200); },
		write: str => output.push(str), end: str => output.push(str)
	});
	try {
		await routes.get('/chat/completions' + (refs ? '/refs' : ''))({
			req: {headers: {authorization: `Bearer ${key}`}}, res,
			readAsString: async () => JSON.stringify({model: 'test', messages, stream}),
			send: (status, data) => assert.fail(`${status}: ${JSON.stringify(data)}`)
		});
		assert.equal(upstream.length, 0);
		if (!stream) return JSON.parse(output.join(''));
		assert.equal(output.pop(), 'data: [DONE]\n\n');
		return output.map(str => JSON.parse(str.slice(6)));
	} finally {
		delete SSE_PROXY_BACKEND[key];
	}
}

const events = {
	openai: [{id: 'o', choices: [{index: 0, delta: {content: 'hi'}, finish_reason: 'stop'}]}],
	responses: [{type: 'response.created', response: {id: 'r'}}, {type: 'response.output_text.delta', delta: 'hi'}, {type: 'response.completed', response: {usage: {input_tokens: 1, output_tokens: 1}}}],
	gemini: [{responseId: 'g', candidates: [{content: {parts: [{text: 'hi'}]}, finishReason: 'STOP'}]}],
	anthropic: [{type: 'message_start', message: {id: 'a'}}, {type: 'message_stop'}]
};
const sse = format => new Response(events[format].map(event =>
	(event.type ? `event: ${event.type}\n` : '') + `data: ${JSON.stringify(event)}\n\n`
).join(''), {headers: {'Content-Type': 'text/event-stream'}});

for (const format of Object.keys(events)) {
	test(`${format} emits new_cached once before model output`, async () => {
		const frames = await request(format, [sse(format)]);
		assert.deepEqual(frames.shift(), {new_cached: ['block']});
		assert.ok(frames[0].choices);
		assert.ok(frames.every(frame => !('new_cached' in frame)));
	});
}
test('Responses retry preserves new_cached', async () => {
	const error = Response.json({error: {code: 'previous_response_not_found'}}, {status: 404});
	const frames = await request('responses', [error, sse('responses')]);
	assert.deepEqual(frames[0], {new_cached: ['block']});
	assert.ok(frames[1].choices);
});
test('ordinary Gemini stream omits new_cached', async () => {
	const frames = await request('gemini', [sse('gemini')], {refs: false});
	assert.ok(frames.every(frame => !('new_cached' in frame)));
});
test('Anthropic non-stream response includes new_cached', async () => {
	const response = Response.json({id: 'a', content: [{type: 'text', text: 'hi'}], stop_reason: 'end_turn'});
	const result = await request('anthropic', [response], {stream: false});
	assert.deepEqual(result.new_cached, ['block']);
});
