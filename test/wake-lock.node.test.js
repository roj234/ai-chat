import test from 'node:test';
import assert from 'node:assert/strict';
import {setWakeLock} from '../src/utils/wakeLock.js';

test('停止后立即重启，只释放上一轮迟到的屏幕锁', async t => {
	const first = Promise.withResolvers();
	const second = Promise.withResolvers();
	const requests = [first, second];
	navigator.wakeLock = {request: () => requests.shift().promise};
	t.after(() => delete navigator.wakeLock);
	const released = [];
	setWakeLock(true);
	setWakeLock(false);
	setWakeLock(true);
	second.resolve({release: () => released.push(2)});
	first.resolve({release: () => released.push(1)});
	await Promise.all([first.promise, second.promise]);
	assert.deepEqual(released, [1]);
	setWakeLock(false);
	await Promise.resolve();
	assert.deepEqual(released, [1, 2]);
});

test('浏览器拒绝常亮后下次请求可重试', async t => {
	const request = t.mock.fn(() => Promise.reject(new Error('not visible')));
	navigator.wakeLock = {request};
	t.after(() => delete navigator.wakeLock);
	setWakeLock(true);
	await Promise.resolve();
	setWakeLock(true);
	await Promise.resolve();
	assert.equal(request.mock.callCount(), 2);
});
