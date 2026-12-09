import test from 'node:test';
import assert from 'node:assert/strict';
import {EventBus} from '../src/utils/EventBus.js';

test('取消 messageInject 监听不影响 pending 子事件', () => {
	const bus = new EventBus();
	const calls = [];
	const event = ['messageInject', 'pending'];
	const off = bus.onoff('messageInject', () => { calls.push('parent'); });
	bus.on(event, () => { calls.push('child'); });
	bus.post(event);
	off();
	bus.post(event);
	assert.deepEqual(calls, ['child', 'parent', 'child']);
});

test('显式删除事件树仍清理子监听', () => {
	const bus = new EventBus();
	const child = ['closeWindow', 1];
	bus.on(child, () => {});
	bus.delete('closeWindow', true);
	assert.ok(!bus.has(child));
});
