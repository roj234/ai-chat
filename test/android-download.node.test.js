import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.IS_ANDROID_BUILD = true;
globalThis.window = {};
globalThis.WebViewApi = {serverPort: () => 1234, getToken: () => 'test'};
const {webviewDownloadFile, webviewStreamDownloadFile} = await import('../vendor/jsBridge.js');

test('Android: 普通 Blob 和空文件都一次提交', async t => {
	const send = t.mock.method(globalThis, 'fetch', async () => new Response(null, {status: 204}));
	for (const blob of [new Blob(['abc']), new Blob()]) {
		await webviewDownloadFile(blob, '测试 + &.txt');
		const [url, init] = send.mock.calls.at(-1).arguments;
		const {pathname, searchParams} = new URL(url);
		assert.equal(pathname, '/save');
		assert.equal(searchParams.get('filename'), '测试 + &.txt');
		assert.equal(searchParams.get('last'), '1');
		assert.equal(searchParams.has('id'), false);
		assert.equal(init.method, 'POST');
		assert.equal(init.body, blob);
	}
	assert.equal(send.mock.callCount(), 2);
});

test('Android: 续传使用原 ID，只提交末块', async t => {
	const send = t.mock.method(globalThis, 'fetch', async () => new Response('1001'));
	const id = await webviewStreamDownloadFile(new Blob(['a']), 'a', false, null);
	await webviewStreamDownloadFile(new Blob(['b']), 'a', true, id);
	const params = send.mock.calls.map(c => new URL(c.arguments[0]).searchParams);
	assert.deepEqual(params.map(p => [p.get('last'), p.get('id')]), [['0', null], ['1', '1001']]);
});

test('Android: 提交错误、网络异常都不能静默成功', async t => {
	const send = t.mock.method(globalThis, 'fetch', async () => new Response('failed', {status: 500}));
	await assert.rejects(webviewDownloadFile(new Blob(), 'a'), /500/);
	send.mock.mockImplementation(async () => { throw new Error('offline'); });
	await assert.rejects(webviewDownloadFile(new Blob(), 'a'), /offline/);
});
