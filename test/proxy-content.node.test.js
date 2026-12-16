import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.IS_ANDROID_BUILD = false;
const {convertResponsesRequest} = await import('../backend/api-proxy/api-proxy-responses.js');
const {convertGeminiRequest} = await import('../backend/api-proxy/api-proxy-gemini.js');

const url = 'data:image/png;base64,YQ==';
const parts = [{type: 'text', text: 'preview'}, {type: 'image_url', image_url: {url, detail: 'low'}}];
const tool = content => ({role: 'tool', tool_call_id: 'c1', content});

test('Responses converts mixed tool output and preserves strings', () => {
	const output = content => convertResponsesRequest({messages: [tool(content)]}).input.flat()[0].output;
	assert.equal(output('ok'), 'ok');
	assert.deepEqual(output(parts), [{type: 'input_text', text: 'preview'}, {type: 'input_image', image_url: url, detail: 'low'}]);
});

test('Gemini separates tool text from media', () => {
	const call = {id: 'c1', type: 'function', function: {name: 'inspect', arguments: '{}'}};
	const {contents} = convertGeminiRequest({messages: [{role: 'assistant', tool_calls: [call]}, tool(parts)]});
	const result = contents.at(-1).parts[0].functionResponse;
	assert.equal(result.response.output, 'preview');
	assert.equal(result.parts.length, 1);
	assert.equal(result.parts[0].inlineData.data, 'YQ==');
});
