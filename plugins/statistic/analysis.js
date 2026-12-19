import {LLM_COST_SCALE} from '/backend/sync.js';
import {finishReasonOf} from "/src/states.js";

const positive = n => Number.isFinite(n) && n > 0 ? n : 0;
const timestamp = n => Number.isFinite(n) && n >= 0 ? n : undefined;

// 按时间边界切分墙钟时间。工具的单次耗时单独累计，重叠区间在总览中只算一次。
function summarize(events) {
	events.sort((a, b) => a.time - b.time);
	const active = {subagent: 0, tool: 0, thinking: 0};
	const sums = {...active, waiting: 0, other: 0};
	const first = events[0]?.time ?? 0;
	let prev = events[0]?.time ?? 0;
	for (const {time, key, change} of events) {
		const delta = time - prev;
		if (active.subagent) sums.subagent += delta;
		else if (active.tool) sums.tool += delta;
		else if (active.thinking) sums.thinking += delta;
		else if (key !== 'skip') sums[key === 'user' ? 'waiting' : 'other'] += delta;
		if (change) active[key] += change;
		prev = time;
	}
	const running = sums.thinking + sums.tool + sums.subagent + sums.other;
	const labels = {thinking: '模型请求', tool: '工具调用', subagent: '子智能体', waiting: '等待用户', other: '网络延迟'};
	return {
		totalTime: (prev - first) / 1000,
		runningTime: running / 1000,
		breakdown: Object.entries(labels).map(([key, label]) => ({key, label, sec: sums[key] / 1000})),
	};
}

export function buildData(messages, logs = []) {
	const events = [];
	function interval(start, duration, key) {
		if (start == null) return;
		const end = start + duration;
		events.push({time: start, key, change: 1}, {time: end, key, change: -1});
		return end;
	}

	const agg = new Map();
	const cachePoints = [];
	let turns = 0, inTokens = 0, outTokens = 0, cachedTokens = 0, cost = 0, latMs = 0, latN = 0;
	let stopped = false, betweenTurns = false;
	messages.forEach((m, idx) => {
		const time = timestamp(m.time);
		if (m.role !== 'assistant') {
			if (m.role === 'user') {
				betweenTurns = stopped;
				if (time != null) events.push({time, key: betweenTurns ? 'skip' : 'user'});
			}
			return;
		}
		turns++;
		const b = logs[idx] ?? m.log;
		// 请求时长已经包含推理与输出。旧消息缺少账单时才用推理时长估算。
		const start = timestamp(b?.time) ?? time;
		// stop → 用户 → 下一次请求：两段空档都不计时，实际请求和工具仍按区间统计。
		if (betweenTurns && start != null) events.push({time: start, key: 'skip'});
		stopped = finishReasonOf(m) === 'stop';
		betweenTurns = false;
		const duration = positive(b?.duration) || Math.max(positive(m.think?.duration), positive(b?.latency));
		let cursor = interval(start, duration, 'thinking');
		m.tool_calls?.forEach(call => {
			const resp = call.result;
			const name = call.function?.name;
			if (!name || !resp) return;
			const ms = positive(resp.duration);
			const toolStart = timestamp(resp.time) ?? cursor;
			// 新版 CreateAgent 只负责启动异步任务；兼容旧版同步调用。
			let key = 'tool';
			if (name === 'CreateAgent' && resp.agentId == null) {
				try {
					const args = JSON.parse(call.function.arguments || '{}');
					if (args.async !== true) key = 'subagent';
				} catch {}
			}
			const end = interval(toolStart, ms, key);
			if (end != null) cursor = Math.max(cursor ?? end, end);
			const tool = agg.get(name) ?? {name, calls: 0, sumMs: 0};
			tool.calls++;
			tool.sumMs += ms;
			agg.set(name, tool);
		});

		if (!b) return;
		const input = positive(b.input_tokens), cached = positive(b.cached_tokens);
		inTokens += input;
		outTokens += positive(b.output_tokens);
		cachedTokens += cached;
		cost += positive(b.cost) * (b.currency === 'CNY' ? 0.15 : 1);
		cachePoints.push(input + cached ? cached / (input + cached) * 100 : 0);
		if (positive(b.latency)) { latMs += b.latency; latN++; }
	});

	const timing = summarize(events);
	cost /= LLM_COST_SCALE;
	return {
		...timing, turns, inTokens, outTokens, cost,
		cache: {avg: cachedTokens ? cachedTokens / (inTokens + cachedTokens) * 100 : 0, points: cachePoints},
		costPerMin: timing.runningTime ? cost * 60 / timing.runningTime : 0,
		avgResponseTime: latN ? latMs / latN : 0,
		tools: [...agg.values()].sort((a, b) => b.calls - a.calls),
	};
}

export function fmtDur(seconds) {
	if (seconds > 0 && seconds < 1) return `${Math.max(1, Math.round(seconds * 1000))}ms`;
	const s = Math.round(seconds);
	return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}
