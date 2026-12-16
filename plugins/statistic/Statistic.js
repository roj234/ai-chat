import "./Statistic.css";
import {getBillingLog, getMessages} from "/src/database.js";
import {LOG_CACHE} from "/src/states.js";
import {buildData, fmtDur} from "./analysis.js";
import {focusWindow, getWindow, openWindow} from "/src/components/Windows.jsx";


/* ========================================================================
   2) cache 图降采样：每个柱子至少 4px，放不下按桶平均
   ======================================================================== */
function downsample(points, maxBars) {
	if (points.length <= maxBars) return points;
	const bucket = Math.ceil(points.length / maxBars);
	const out = [];
	for (let i = 0; i < points.length; i += bucket) {
		const slice = points.slice(i, i + bucket);
		out.push(slice.reduce((a, b) => a + b, 0) / slice.length);
	}
	return out;
}

/* ========================================================================
   3) 渲染（只算数值，样式在 run-card.css）
   ======================================================================== */
const fmtK = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n));
const fmtMs = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms.toFixed(0)}ms`);

let maxBars = 80;

async function renderStatistic(conv) {
	const msgs = await getMessages(conv);
	const logs = await Promise.all(msgs.map(m => {
		if (m.role !== 'assistant') return;
		return m[LOG_CACHE] ?? m.log ?? (m.id >= 0 ? getBillingLog(m.id) : undefined);
	}));
	const d = buildData(msgs, logs);

	d.breakdown = d.breakdown.filter(b => b.sec).sort((a, b) => b.sec - a.sec);
	const total = d.breakdown.reduce((a, b) => a + b.sec, 0);
	// 所有工具耗时都为 0 时避免 0/0 = NaN 宽度
	const maxTime = Math.max(1, ...d.tools.map(t => t.sumMs));
	const cachePoints = downsample(d.cache.points, maxBars);

	const bars = d.breakdown.map((b) => <span style={`width:${(b.sec / total * 100)}%;background:var(--c-${b.key})`}></span>);

	const rows = d.breakdown.map((b) => <div className={`tb-row${b.key === 'waiting' ? ' tb-row--wait' : ''}`}>
		<span className="name"><span className="dot" style={`background:var(--c-${b.key})`}></span>{b.label}</span>
		<span className="dur">{fmtDur(b.sec)}</span>
		<span className="pct">{Math.round((b.sec / total) * 100)}%</span>
	</div>);

	return <article className="run-card">
		<section className="section">
			<h2 className="section-title">耗时
				<span className={"spacer"}></span>
				<span title={"不含 stop 后用户换轮的间隔"}>运行 {fmtDur(d.runningTime)} · 共计 {fmtDur(d.totalTime)}</span>
			</h2>
			<div className="stacked-bar" role="img">{bars}</div>
			<div className="time-breakdown">{rows}</div>
		</section>

		<section className="section">
			<h2 className="section-title">消耗<span className={"spacer"}></span><span>{d.turns} 次请求</span></h2>
			<div className="stat-grid">
				<div className="stat">
					<div className="label">输入</div>
					<b className="value">{fmtK(d.inTokens)}</b></div>
				<div className="stat">
					<div className="label">输出</div>
					<b className="value">{fmtK(d.outTokens)}</b></div>
				<div className="stat">
					<div className="label">花费</div>
					<b className="value">${d.cost.toFixed(2)}<small> · ${d.costPerMin.toFixed(2)}/min</small></b></div>
			</div>
			{d.cache.points.length > 0 && <>
				<div className="cache-head">
					<span className="cache-label">缓存命中 {d.cache.avg.toFixed(2)}%</span>
					<span className="cache-label">平均延迟 {fmtMs(d.avgResponseTime)}</span>
				</div>
				<div className="cache-chart" id="cache-chart">
					<div className="cache-avg-line" style={`--avg:${d.cache.avg}%`}></div>
					<div className="cache-bars">
						{cachePoints.map((p, i) =>
							<div className={`cache-bar${p < d.cache.avg ? ' cache-bar--low' : ''}`}
								 style={`height:${p}%`}
								 title={`请求 ${i + 1} · ${p.toFixed(2)}% hit`}></div>)}
					</div>
				</div>
				<div className="cache-x"><span>1</span><span>请求 →</span><span>{d.cache.points.length}</span></div>
			</>}
		</section>

		{d.tools.length > 0 && <section className="section">
			<h2 className="section-title">工具（次数 · 累计 · 平均）</h2>
			{d.tools.map((t) =>
				<div className="tool-row">
					<span className="tool-name" title={t.name}>{t.name}</span>
					<div className="tool-track">
						<div className={`tool-fill${t.sumMs / t.calls >= 1000 ? ' tool-fill--exec' : ''}`}
							 style={`width:${(t.sumMs / maxTime * 100)}%`}></div>
					</div>
					<span className="tool-meta"><span className="calls">{t.calls}</span><span
						className="avg">{fmtMs(t.sumMs)} · {fmtMs(t.sumMs / t.calls)}</span></span>
				</div>)}
		</section>}
	</article>;
}

export const openStatistic = conv => {
	const id =  "statistic-"+conv.id;
	const ws = getWindow(id);
	if (ws) return focusWindow(ws);

	renderStatistic(conv).then(element => {
		openWindow({
			id,
			title: `会话分析 (${conv.title || '无标题会话'}) at ${new Date(conv.time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`,
			element,
			height: 0.5,
			width: 460,
			//dock: 'right'
		});
	});
}