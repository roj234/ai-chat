import test from 'node:test';
import assert from 'node:assert/strict';
import {buildData, fmtDur} from '../plugins/statistic/analysis.js';

import {finishReasonOf, MessageRoles} from '../src/message-roles.js';

test('结束状态按角色推导，生成中和中断优先于未完成的工具调用', t => {
	MessageRoles.narrator = {role: 'assistant'};
	t.after(() => { delete MessageRoles.narrator; });
	assert.equal(finishReasonOf({role: 'user'}), undefined);
	const m = {role: 'narrator'};
	assert.equal(finishReasonOf(m), 'stop');
	m.tool_calls = [call('Read')];
	assert.equal(finishReasonOf(m), 'tool_calls');
	m.error = {name: 'disconnect'};
	assert.equal(finishReasonOf(m), 'error');
	for (const partial of ['interrupt', 'length', 'generating']) {
		assert.equal(finishReasonOf({...m, partial}), partial === 'generating' ? '' : partial);
	}
});

const user = time => ({role: 'user', time});
const assistant = (time, extra) => ({role: 'assistant', time, ...extra});
const call = (name, result) => ({function: {name}, result});
const seconds = (data, key) => data.breakdown.find(row => row.key === key).sec;

test('末尾用户消息不清空总时长，普通回复与推理不重复计时', () => {
	const d = buildData([user(0), assistant(1000, {think: {duration: 500}}), assistant(4000, {partial: 'interrupt'}), user(9000)],
		[null, {time: 1000, duration: 2000}, {time: 4000, duration: 3000}]);
	assert.equal(d.totalTime, 9);
	assert.equal(seconds(d, 'thinking'), 5);
	assert.equal(seconds(d, 'waiting'), 2);
	assert.equal(seconds(d, 'other'), 2);
	assert.equal(d.runningTime, 7);
});

test('并行工具按区间并集计时，明细保留各次实际耗时', () => {
	const d = buildData([assistant(1000, {
		log: {duration: 1000}, tool_calls: [call('Read', {time: 2000, duration: 5000}), call('Read', {time: 3000, duration: 2000})],
	}), user(8000)]);
	assert.equal(d.totalTime, 7);
	assert.equal(seconds(d, 'tool'), 5);
	assert.equal(seconds(d, 'waiting'), 1);
	assert.deepEqual(d.tools, [{name: 'Read', calls: 2, sumMs: 7000}]);
});

test('stop 后用户消息两侧的空档均不计时，保留两次请求', () => {
	const d = buildData([
		assistant(1000, {log: {duration: 40000, cost: 1000000}}),
		user(45000), assistant(48000, {log: {duration: 20000}}),
	]);
	assert.equal(seconds(d, 'waiting'), 0);
	assert.equal(seconds(d, 'other'), 0);
	assert.equal(d.totalTime, 67);
	assert.equal(d.runningTime, 60);
	assert.equal(d.costPerMin, 1);
	assert.equal(d.outTokens, 0);
});

test('末尾用户消息只在 stop 后排除，不再按一小时阈值判断', () => {
	const elapsed = tool_calls => buildData([
		assistant(1000, {tool_calls, log: {duration: 1000}}), user(7202000),
	]);
	assert.equal(elapsed().totalTime, 7201);
	assert.equal(seconds(elapsed([call('Read')]), 'waiting'), 7200);
});

test('缺少账单和工具时间戳时回退，忽略非法时长', () => {
	const d = buildData([assistant(1000, {
		think: {duration: 1000}, tool_calls: [call('CreateAgent', {duration: 500}), call('Read', {duration: Infinity}), call('Write', {duration: -200})],
	})]);
	assert.equal(d.totalTime, 1.5);
	assert.equal(seconds(d, 'subagent'), 0.5);
	assert.equal(seconds(d, 'tool'), 0);
	assert.equal(buildData([]).totalTime, 0);
});

test('分钟进位与毫秒显示', () => {
	assert.equal(fmtDur(59.9), '1m 00s');
	assert.equal(fmtDur(0.125), '125ms');
});
