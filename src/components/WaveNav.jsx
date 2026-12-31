import {$computed, $foreach, $vforeach, $watch, unconscious} from "unconscious";

import "./WaveNav.css";
import {PASSIVE_EVENT} from "@roj234/shared";
import {VirtualList} from "unconscious/common/VirtualList.js";
import {getTextContent} from "../utils/utils.js";
import {prettyTime} from "unconscious/common/Utils.js";
import {deepEqual} from "@roj234/shared/objects";

const BASE_HEIGHT = 18; // 必须和CSS相同
const BAR_HEIGHT = 3;
const BASE_WIDTH = 10;   // 默认短横线宽度(px)
const MAX_ADD_WIDTH = 34; // 波峰最大额外伸长宽度(px)
const WAVE_RADIUS = 75;   // 正弦波影响半径(px)

const isUserMessage = item => item.key.role === 'user' && item.key.label == null;

/**
 * 正弦波浪导航条
 * @param {AiChat.MessageListItem[]} blocks
 * @param {VirtualList} messageList
 * @param {HTMLDivElement} container
 */
export const createWaveNav = (blocks, messageList, container) => {
	const userMessages = $computed(() => blocks.filter(isUserMessage), [blocks]);

	let lastTop, lastActive, lastY;
	let lastClosestIdx = -1;
	let widths;
	let scheduled;

	function updateSineWave(pointerY) {
		lastY = pointerY;

		let closestIdx = -1;
		let closestY = -1;
		let closestElem = null;
		let minDistance = Infinity;

		const vl = waveNav.firstElementChild;

		const count = vl.childElementCount;
		if (!count) return;

		lastTop ??= vl.firstElementChild.getBoundingClientRect().top;
		if (widths?.length !== count) widths = new Float32Array(count);

		waveNav.classList.add('-in');
		vl.childNodes.forEach((item, idx) => {
			const itemCenterY = lastTop + idx * BASE_HEIGHT + (BASE_HEIGHT / 2);
			const dist = Math.abs(pointerY - itemCenterY);

			if (dist < minDistance) {
				minDistance = dist;
				closestIdx = idx;
				closestY = itemCenterY;
				closestElem = item;
			}

			if (dist < WAVE_RADIUS) {
				const ratio = dist / WAVE_RADIUS;
				// 钟形正弦波包络
				widths[idx] = (Math.cos(ratio * Math.PI) + 1) / 2;
			} else {
				widths[idx] = 0;
			}
		});

		if (!scheduled) {
			scheduled = requestAnimationFrame(() => {
				scheduled = 0;
				vl.childNodes.forEach((item, idx) => {
					const bar = item.firstElementChild;
					const width = BASE_WIDTH + MAX_ADD_WIDTH * widths[idx];
					bar.style.width = `${width.toFixed(1)}px`;
				})
			});
		}

		if (lastClosestIdx === closestIdx) return lastClosestIdx;
		lastClosestIdx = closestIdx;

		lastActive?.classList.remove('-active');
		lastActive = closestElem;

		// 显示波峰对应的用户消息单行预览气泡
		if (closestIdx !== -1 && minDistance < 45) {
			const msg = userMessages[closestIdx].key;
			waveTooltip.replaceChildren(<span className="-ago">{prettyTime(msg.time)}</span>, getTextContent(msg)?.slice(0, 500));
			waveTooltip.style.top = `${closestY - 16}px`;
			waveTooltip.classList.add('-show');
			closestElem.classList.add('-active');
		} else {
			waveTooltip.classList.remove('-show');
		}
		return closestIdx;
	}

	function resetSineWave() {
		waveNav.classList.remove('-in');
		waveTooltip.classList.remove('-show');

		cancelAnimationFrame(scheduled);
		lastActive?.classList.remove('-active');
		lastClosestIdx = -1;
		lastTop = null;
		lastActive = null;
		scheduled = 0;
	}

	function scrollToUserMsg(idx, item) {
		if (idx) item = userMessages[idx];
		messageList.scrollIntoView(
			item,
			{  block: 'start' }
		);
	}

	let lastTouchedIdx = -1;
	let waveTooltip = <div className="-tooltip" />;
	const itemRenderer = (item) => {
		return <div className='-item' _key={item} onClick={() => scrollToUserMsg(null, item)}>
			<div className="-bar" />
		</div>
	};
	const isLong = $computed(() => userMessages.length > 100);
	let waveNav = <div className="-nav"
		onMouseMove={ev => updateSineWave(ev.clientY)}
		onMouseLeave={resetSineWave}
		onTouchStart.passive={(e) => {
			const touchY = e.touches[0].clientY;
			lastTouchedIdx = updateSineWave(touchY);
		}}
		onTouchMove.passive={(e) => {
			const touchY = e.touches[0].clientY;
			const currentIdx = updateSineWave(touchY);

			if (currentIdx !== -1 && currentIdx !== lastTouchedIdx) {
				lastTouchedIdx = currentIdx;
				scrollToUserMsg(currentIdx);
				navigator.vibrate?.(8);
			}
		}}
		onTouchEnd={() => {
			if (lastTouchedIdx !== -1) scrollToUserMsg(lastTouchedIdx);
			setTimeout(resetSineWave, 150);
		}}
	>{() => unconscious(isLong) ? $vforeach(userMessages, itemRenderer) : <div className="_vl">{$foreach(userMessages, itemRenderer)}</div>}</div>;

	waveNav.addEventListener('scroll', () => {
		if (lastTop != null) {
			lastTop = null;
			updateSineWave(lastY);
		}
	});

	let lastItem;
	const onScroll = () => {
		const currentItem = new Set;
		let currentItemInvisible;

		for (let i = messageList._start; i < messageList._end; i++) {
			const item = messageList.items[i];
			if (isUserMessage(item)) {
				const rect = messageList.getValue(i).getBoundingClientRect();
				if (rect.top > 0) {
					if (rect.top > innerHeight) break;
					currentItem.add(item);
				}
				currentItemInvisible = item;
			}
		}

		if (!currentItem.size) {
			if (currentItemInvisible) {
				currentItem.add(currentItemInvisible);
			} else {
				for (let i = messageList._start - 1; i >= 0; i--) {
					const item = messageList.items[i];
					if (isUserMessage(item)) {
						currentItem.add(item);
						break
					}
				}
			}
		}

		if (!deepEqual(lastItem, currentItem)) {
			lastItem = currentItem;
			waveNav.firstElementChild.childNodes.forEach((item) => {
				item.classList.toggle('-current', currentItem.has(item._key));
			});
		}
	};

	$watch(userMessages, () => {onScroll(); waveNav.classList.toggle('long', userMessages.length > 100) }, false);
	container.addEventListener('scroll', onScroll, PASSIVE_EVENT);
	container.append(<div className="wave-nav">{waveNav}{waveTooltip}</div>);
}

