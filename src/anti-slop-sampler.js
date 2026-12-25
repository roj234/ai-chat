import {showToast} from "./components/Layer.js";
import {$state, debugSymbol, isReactive} from "unconscious";

const RAW_MESSAGE = debugSymbol("RAW_MESSAGE");
const LOOKBEHIND = 512;

export const attachAntiSlopPresets = (row, item) => {
	const input = row.querySelector('textarea');
	const select = <select title='AntiSlop 预设' />;
	let schedule;
	let hasError;
	const mo = new MutationObserver((mutations) => {
		clearTimeout(schedule);
		button.disabled = hasError = input.classList.contains('invalid');
		button.textContent = '追加选定项';
	});
	mo.observe(input, {attributes: true});

	let antiSlopPresets = {};
	const io = new IntersectionObserver(async (entries) => {
		if (entries.at(-1).isIntersecting) {
			io.disconnect();
			antiSlopPresets = (await import("/media/AntiSlop-presets.js")).default;
			for (const [id, {description, patterns}] of Object.entries(antiSlopPresets)) {
				select.add(new Option(description + ' · ' + Object.keys(patterns).length + ' 条', id));
			}
		}
	});
	io.observe(select);

	const button = <button className="btn ghost sm" onClick={() => {
		button.disabled = true;
		try {
			const result = input.value.trim() ? item.pattern(input.value) : [{}];
			if (!Array.isArray(result)) return

			const current = result[0];
			const merged = {...antiSlopPresets[select.value].patterns, ...current};
			const count = Object.keys(merged).length - Object.keys(current).length;
			if (count) {
				input.value = JSON.stringify(merged, null, 2);
				input.dispatchEvent(new Event('input', {bubbles: true}));
				input.dispatchEvent(new Event('change', {bubbles: true}));
			}
			button.textContent = count ? '新增 '+count+' 条' : '规则已全部存在';
		} catch (error) {
			button.textContent = '请先修正语法';
		}
		schedule = setTimeout(() => {
			button.disabled = hasError;
			button.textContent = '追加选定项';
		}, 1000);
	}}>追加选定项</button>;

	input.before(<div className="row">
		{select}
		{button}
	</div>);
};

const LOCAL_DISTANCE = 32;
const SEARCH_DISTANCE = [0, 0, 4, 8, 16, 24, 32];

/**
 *
 * @param {number} topP
 * @param {number} minP
 * @param {Record<string, number>} patterns 阻止生成的模式
 * @param {{retry: Function}} context 用于重新调用API的上下文函数
 * @param {number} [window=100] 保留最近window个token用于回退
 * @return {AiChat.AntiSlop}
 */
export const createAntiSlopSampler = (topP, minP, patterns, context, window = 100) => {
	const constant_pattern_tmp = [];
	const prob_patterns = Object.entries(patterns).filter(([pattern, prob]) => {
		if (prob !== 1) return true;
		constant_pattern_tmp.push(pattern);
	}).map(([str, prob]) => ({
		regex: new RegExp(str, "g"),
		threshold: prob,
	}));
	const constant_pattern = constant_pattern_tmp.length ? new RegExp("(?:"+constant_pattern_tmp.join(")|(?:")+")", "g") : /(?!)/;

	const prob_pattern_indices = Array(prob_patterns.length).fill(0);
	let constant_pattern_index = 0;

	// 总重试次数，仅用于统计
	let retries = 0;

	// 连续拒绝检测
	let localFailures = 0;
	let newDistance = 0;

	const toastMessage = $state();
	let toast;
	let toastTime;
	let toastTimer;
	const displayToast = (message) => {
		const now = Date.now();
		if (message) {
			toastTime = now;
			toastMessage.value = message;
			if (!toast) {
				toast = showToast(toastMessage, 'error', 0);
			}
		}
		if (!toastTimer) {
			const prevToastTime = toastTime;
			toastTimer = setTimeout(() => {
				toastTimer = null;
				if (toastTime !== prevToastTime) return displayToast();
				if (toast) {
					toast();
					toast = null;
				}
			}, 2000);
		}
	}

	/**
	 * @type {{
	 *     token: string,
	 *     start: number,
	 *     end: number,
	 *     candidates: {
	 *         token: string,
	 *         prob: number
	 *     }[]
	 * }[]}
	 */
	const history = [];

	/**
	 * @param {OpenAI.ChatChoice} chunk
	 * @param {AiChat.AssistantMessage} message
	 * @return true | undefined
	 */
	const sample = (chunk, message) => {
		const logprobs_list = chunk.logprobs?.content;
		if (!logprobs_list) return;

		// llama.cpp 有时不生成文本也返回概率，现在修了吗？
		if (!chunk.delta?.content && !chunk.delta?.reasoning_content && !chunk.delta.reasoning) return;
		// 不支持工具调用
		if (message.tool_calls) return;

		const contentArr = message.content.at(-1);
		if (!contentArr) return;
		if (contentArr.type !== 'text') {
			displayToast("AntiSlop 不支持的内容结构！这是未来的开源模型吗？");
			return;
		}

		/** @type {string} */
		let content = message[RAW_MESSAGE] ?? ((message.think?.content || "") + contentArr.text);
		const isThinking = isReactive(message.think);

		for (const logprobs of logprobs_list) {
			const start = content.length;
			const token = logprobs.token;
			content += token;
			const end = content.length;

			let topLogProbs = logprobs.top_logprobs;
			let filteredCandidates = [];
			if (topLogProbs) {
				let candidates = topLogProbs.map(c => ({
					token: c.token,
					prob: Math.exp(c.logprob) // 将 logprob 转为线性概率
				}));

				// Min-P
				if (candidates.length > 0) {
					const maxProb = candidates[0].prob;
					candidates = candidates.filter(c => c.prob >= maxProb * minP);
				}

				// Top-P
				let cumSum = 0;
				for (const c of candidates) {
					filteredCandidates.push(c);
					cumSum += c.prob;
					if (cumSum >= topP) break; // 达到阈值，跳出循环
				}
			} else {
				filteredCandidates = logprobs.top_probs;
			}

			history.splice(0, history.length - window);
			history.push({
				token,
				start,
				end,
				// 删除已经选中的这项
				candidates: filteredCandidates.filter(c => c.token !== token)
			});
			constant_pattern.lastIndex = Math.max(constant_pattern_index, content.length - LOOKBEHIND); // 重置正则状态
			let match = constant_pattern.exec(content);
			if (!match) {
				const other_pattern = prob_patterns;
				for (let i = 0; i < other_pattern.length; i++){
					const {regex, threshold} = other_pattern[i];
					regex.lastIndex = Math.max(prob_pattern_indices[i], content.length - LOOKBEHIND);

					match = regex.exec(content);
					if (match) {
						prob_pattern_indices[i] = match.index+1;
						if (Math.random() > threshold) {
							displayToast(`违反约束: "${match[0]}" 位置 ${match.index}\n概率跳过`);
							match = null;
						}
						else break;
					}
				}
			}

			if (match) {
				let matchStartIdx = match.index;

				// 多次失败时允许 DFS 搜索更早的分叉点。
				matchStartIdx -= Math.ceil(Math.random() * SEARCH_DISTANCE[Math.min(localFailures, SEARCH_DISTANCE.length - 1)]);
				newDistance = 0;
				localFailures++;

				let targetIdx = history.findIndex(item => item.start <= matchStartIdx && item.end > matchStartIdx);
				history.length = targetIdx + 1;

				while (history.length) {
					const last = history.at(-1);
					const { start, token, candidates } = last;

					while (candidates.length) {
						const nextBest = candidates.shift();

						last.token = nextBest.token;
						last.end = last.start + nextBest.token.length;
						let newPrefix = content.slice(0, start) + nextBest.token;

						constant_pattern.lastIndex = matchStartIdx - match[0].length;
						if (constant_pattern.exec(newPrefix)) continue;

						++retries;
						displayToast(`违反约束(第${retries}次重试): "${match[0]}" 位置 ${start}\n重选: "${token}" -> "${nextBest.token}" (概率: ${(nextBest.prob*100).toFixed(2)}%)`);

						constant_pattern_index = start;
						prob_pattern_indices.fill(start);

						// prefill
						message[RAW_MESSAGE] = newPrefix;
						if (message.think) {
							const format = message.think.format;
							if (format.startsWith("m")) {
								newPrefix = newPrefix.slice(format.length+1);
							}

							if (isThinking) {
								message.think.content = newPrefix;
							} else {
								let tend = message.think.content.length;
								if (start < tend) {
									message.think.content = newPrefix;
									contentArr.text = '';
								} else {
									message.think.content = newPrefix.slice(0, tend);
									contentArr.text = newPrefix.slice(tend);
								}
							}
						} else {
							contentArr.text = newPrefix;
						}

						context.retry();
						return true;
					}
					history.pop();
				}

				displayToast("错误：回退至滑动窗口起点仍无法避开非法模式。");
				return;
			}

			newDistance += token.length;
			if (newDistance >= LOCAL_DISTANCE) {
				localFailures = 0;
				newDistance = 0;
			}
		}

		displayToast();
		message[RAW_MESSAGE] = content;
	};

	return {sample};
}

