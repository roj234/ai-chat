import {$watch} from "unconscious";

import "./WaveNav.css";
import {PASSIVE_EVENT} from "@roj234/shared";
import {VirtualList} from "unconscious/common/VirtualList.js";
import {getTextContent} from "../utils/utils.js";
import {prettyTime} from "unconscious/common/Utils.js";

const isUserMessage = item => item.key.role === 'user' && item.key.label == null;

/**
 * 正弦波浪导航条
 * @param {AiChat.MessageListItem[]} blocks
 * @param {VirtualList} messageList
 * @param {HTMLDivElement} container
 */
export const createWaveNav = (blocks, messageList, container) => {
	const track = <div className="-track" />;
	const nav = <div className="-nav">{track}</div>;
	const tooltip = <div className="-tooltip" />;
	container.append(<div className="wave-nav">{nav}{tooltip}</div>);

	let messages = [];
	const indices = new Map();
	let current, preview;
	let rowHeight = 18;
	let pointerY = null;
	let press = null;
	let browsing = false;
	let idleTimer, frame;

	// 用完整高度保留原生惯性滚动，只复用视口和上下各两条缓冲区的刻度。
	function render() {
		const top = nav.scrollTop;
		const height = nav.clientHeight;
		const count = Math.min(messages.length, Math.ceil(height / rowHeight) + 5);
		const start = Math.max(0, Math.min(messages.length - count, Math.floor(top / rowHeight) - 2));
		const y = pointerY == null ? null : Math.max(0, Math.min(height - 1, pointerY));
		const active = y == null ? -1 : Math.floor((top + y) / rowHeight);
		while (track.childElementCount > count) track.lastElementChild.remove();
		while (track.childElementCount < count) {
			track.append(<div className="-item"><div className="-bar" /></div>);
		}
		const item = messages[active];
		nav.classList.toggle('-in', !!item);
		for (let i = 0; i < count; i++) {
			const index = start + i;
			const row = track.children[i];
			row.style.transform = `translateY(${index * rowHeight}px)`;
			row.classList.toggle('-current', messages[index] === current);
			row.classList.toggle('-active', index === active);
			if (item) {
				const distance = Math.abs((index + 0.5) * rowHeight - top - y);
				const wave = distance < 75 ? (1 + Math.cos(Math.PI * distance / 75)) / 2 : 0;
				row.firstElementChild.style.width = `${10 + 34 * wave}px`;
			}
		}
		if (item && item !== preview) {
			const msg = item.key;
			tooltip.replaceChildren(<span className="-ago">{prettyTime(msg.time)}</span>, getTextContent(msg)?.slice(0, 500));
		}
		preview = item;
		tooltip.classList.toggle('-show', !!item);
		if (item) tooltip.style.top = `${nav.getBoundingClientRect().top + (active + 0.5) * rowHeight - top - 16}px`;
	}

	function schedule() {
		frame ??= requestAnimationFrame(() => {
			frame = null;
			render();
		});
	}

	function follow() {
		const index = indices.get(current);
		if (!browsing && index != null) nav.scrollTop = (index + 0.5) * rowHeight - nav.clientHeight / 2;
		schedule();
	}

	function resize() {
		rowHeight = parseFloat(getComputedStyle(nav).getPropertyValue('--wave-row')) || 18;
		track.style.height = `${messages.length * rowHeight}px`;
		follow();
	}

	function finish() {
		clearTimeout(idleTimer);
		browsing = false;
		pointerY = null;
		press = null;
		schedule();
	}

	// 惯性滚动期间保持预览；结束后等正文再次滚动才恢复跟随。
	function idle() {
		clearTimeout(idleTimer);
		if (!press) idleTimer = setTimeout(finish, 1800);
	}

	function locate(e) {
		pointerY = e.clientY - nav.getBoundingClientRect().top;
		return messages[Math.floor((nav.scrollTop + pointerY) / rowHeight)];
	}

	nav.addEventListener('pointerdown', e => {
		if (!e.isPrimary || e.button !== 0) return;
		browsing = true;
		press = {x: e.clientX, y: e.clientY, item: locate(e)};
		clearTimeout(idleTimer);
		schedule();
	});
	nav.addEventListener('pointermove', e => {
		if (!e.isPrimary) return;
		if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 6) press.moved = true;
		locate(e);
		schedule();
	});
	nav.addEventListener('pointercancel', () => {
		// 浏览器接管触摸滚动后会取消指针，绝不能据此触发跳转。
		press = null;
		idle();
	});
	nav.addEventListener('pointerleave', e => {
		if (e.pointerType === 'mouse') finish();
	});
	nav.addEventListener('pointerup', e => {
		if (!press || !e.isPrimary) return;
		const item = locate(e);
		const tap = !press.moved && item && press.item === item && Math.hypot(e.clientX - press.x, e.clientY - press.y) <= 6;
		press = null;
		if (!tap) return idle();
		finish();
		messageList.scrollIntoView(item, {behavior: 'smooth', block: 'start'});
	});
	nav.addEventListener('wheel', e => {
		browsing = true;
		locate(e);
		idle();
	}, PASSIVE_EVENT);
	nav.addEventListener('scroll', () => {
		if (browsing) idle();
		schedule();
	}, PASSIVE_EVENT);

	const onScroll = () => {
		let currentItem;
		let currentItemInvisible;

		for (let i = messageList._start; i < messageList._end; i++) {
			const item = messageList.items[i];
			if (item && isUserMessage(item)) {
				if (messageList.getValue(i)?.getBoundingClientRect().top > 0) {
					currentItem = item;
					break;
				}

				currentItemInvisible = item;
			}
		}

		currentItem ??= currentItemInvisible;
		if (currentItem == null) {
			for (let i = messageList._start - 1; i >= 0; i--) {
				const item = messageList.items[i];
				if (item && isUserMessage(item)) {
					currentItem = item;
					break
				}
			}
		}

		if (current !== currentItem) {
			current = currentItem;
			follow();
		}
	};

	function rebuild() {
		messages = blocks.filter(isUserMessage);
		indices.clear();
		messages.forEach((item, index) => indices.set(item, index));
		resize();
		requestAnimationFrame(onScroll);
	}
	$watch(blocks, rebuild, false);
	container.addEventListener('scroll', onScroll, PASSIVE_EVENT);
	new ResizeObserver(resize).observe(nav);
	rebuild();
}
