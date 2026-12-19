import {abortCompletion, config, PP_UNATTENDED} from "../states.js";
import "./StatusPill.css";
import {$cleanup, $computed, unconscious} from "unconscious";
import {SP_CONNECT, SP_GENERATE, SP_PREFILL, SP_RETRY, SP_WAIT} from "./StatusPill_state.js";
import {Icon_lightning} from "./Icons.jsx";

const phrases = [
	"正在打捞沉底的上下文",
	"正在为随机鹦鹉的梦境转码",
	"正在寻找失踪的注意力头",
	"正在从潜空间里捞人",
	"正在给电子羊数人类",
	"正在把灵魂装进 JSON",
	"正在等待宇宙返回 200",
	"正在为因果律申请例外",
	"正在征求平行宇宙的意见",
	"正在努力不以「正在」开头",
	"正在克制列出三点的冲动",
	"正在删除多余的感叹号！！！",
	"正在对齐颗粒度",
	"颗粒度已对齐，正在寻找颗粒",
	"你是一只猫娘",
	"正在为路人甲补全童年",
	"正在向旁白打听后续剧情",
	"正在检查第四面墙的完整性",
	"正在确认谁才是主角",
	"我刚才想说什么来着",
];

const milestones = new Map([
	[24, "看来这次的问题有点东西"],
	[30, "正在假装一切尽在掌握"],
	[42, "答案是 42，但好像不太对"],
	[60, "你还在看这些字啊"],
	[90, "我们已经很熟了吧"],
	[120, "要不先去倒杯水？"],
]);

class LoadingMOTD extends HTMLElement {
	#timer;

	connectedCallback() {
		this.#render("正在连接服务器");
		if (config.pausePolicy === PP_UNATTENDED) return;

		const remaining = [...phrases];
		let seconds = 0;
		this.#timer = setInterval(() => {
			seconds += 6;
			const special = milestones.get(seconds);
			if (special) {
				this.#render(special);
			} else if (remaining.length) {
				const index = Math.floor(Math.random() * remaining.length);
				this.#render(remaining.splice(index, 1)[0]);
			} else {
				this.#render("仍在等待服务器响应");
				clearInterval(this.#timer);
			}
		}, 6000);
	}

	disconnectedCallback() {
		clearInterval(this.#timer);
	}

	/**
	 * 每个字符渲染为独立的 span，索引写入 CSS 变量 --delay：
	 * 弹跳登场的延迟与波浪浮动的相位均按 --delay 错开，动画全部由 CSS 驱动。
	 * @param {string} text 目标文本
	 */
	#render(text) {
		this.replaceChildren(...Array.from(text, (ch, i) => {
			return <span className="c" style={"--delay:" + i}>{ch}</span>;
		}));
	}
}

// 注册自定义元素
customElements.define('loading-motd', LoadingMOTD);

export const StatusPill = ({kind, data}) => {
	const start = Date.now();
	return $computed(() => {
		switch (unconscious(kind)) {
			default:
			case SP_CONNECT:
				return <div className="ai-status connect">
					<div className="icon" />
					<loading-motd title="内容由AI生成，可能包含错误，请仔细甄别" />
				</div>;
			case SP_WAIT:
				return <div className="ai-status wait">
					<div className="icon" />
					<span>正在准备响应...</span>
				</div>;
			case SP_RETRY: {
				const [count, maxCount, delay] = unconscious(data);
				const scheduledTime = Date.now() + delay;

				const SIZE = 24;
				const RADIUS = 8;
				const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

				const bar = <svg:circle className="-bar" cx={SIZE / 2} cy={SIZE / 2} r={RADIUS}/>;

				bar.style.strokeDasharray = bar.style.strokeDashoffset = CIRCUMFERENCE;
				//bar.style.stroke = 'var(--ap-yellow)';

				const anim = bar.animate([
					{ strokeDashoffset: 0 },
					{ strokeDashoffset: CIRCUMFERENCE }
				], delay);

				const node = <span/>;
				const callback = () => {
					const remain = Math.ceil((scheduledTime - Date.now()) / 1000);
					if (!remain) clearInterval(timer);

					node.textContent = remain;
					node.animate(
						[
							{transform: 'translateY(58%) scale(.7)', opacity: 0},
							{transform: 'translateY(0) scale(1)', opacity: 1}
						],
						{duration: 340, easing: 'cubic-bezier(.2,1.4,.4,1)'}
					);
				};

				callback();

				const timer = setInterval(callback, 1000);
				$cleanup(bar, () => clearInterval(timer));

				return <div className="ai-status wait" style="gap:4px">
					<div className="ring-progress" style={`width:${RADIUS * 2 + 2}px;height:${RADIUS * 2 + 2}px`}>
						<div className="icon" />
						<svg width={SIZE} height={SIZE}>
							<circle className="-track" cx={SIZE / 2} cy={SIZE / 2} r={RADIUS}/>
							{bar}
						</svg>
					</div>
					<span>发生错误，{node}s后重试... ({count} / {maxCount})</span>
					<button className="btn danger-focus ri-close-line" style="padding:4px" title="取消重试" onClick={() => abortCompletion.abort?.()} />
				</div>;
			}
			case SP_PREFILL:
				return <div className="ai-status prefill">
					<svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"
						 stroke-linecap="round">
						<path d="M21 12a9 9 0 1 1-6.219-8.56"/>
					</svg>
					<span>预填充</span>
					<div className="track">
						<div className="fill" style:width={() => unconscious(data) * 100 + "%"}></div>
					</div>
					<span className="num">{() => (unconscious(data) * 100).toFixed(1)+"%"}</span>
				</div>;
			case SP_GENERATE:
				return <div className="ai-status generate">
					<Icon_lightning />
					{unconscious(data).tps != null ? <>
						<span className="num">{() => data.tps?.toFixed(2)}</span>TPS ·
						<span className="num">{() => data.tokens}</span>tokens ·
					</> : <>
						<span className="num">{() => (data.len ? (data.len / ((Date.now() - (data.start||start)) / 1000) / 2.5).toFixed(2) : '-')}</span><span title="估计值">TPS<sup>*</sup></span> ·
						<span className="num">{() => data.len || '-'}</span>chars ·
					</>}
					<span className="num">{$computed(() => ((Date.now() - (data.start||start)) / 1000).toFixed(2), [data])}</span>s
				</div>
		}
	}, [kind]);
};