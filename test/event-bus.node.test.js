import test from 'node:test';
import assert from 'node:assert/strict';
import {EventBus} from '../src/utils/EventBus.js';
import {NestedMap} from 'unconscious/common/NestedMap.js';

test('NestedMap 删除父值保留子节点，删除最后一个子值后回收空路径', () => {
	const map = new NestedMap();
	const child = ['messageInject', 'pending', 1];
	map.set('messageInject', 'parent').set(child, 'child');
	map.delete('messageInject');
	assert.equal(map.has('messageInject'), false);
	assert.equal(map.get(child), 'child');
	assert.equal(map.size, 1);
	map.delete(child);
	assert.equal(map.getChildren('messageInject'), undefined);
	assert.equal(map.size, 0);
});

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
