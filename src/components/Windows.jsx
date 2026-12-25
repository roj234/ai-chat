import "./Windows.css";

import {$computed, $foreach, $state, $update, $watchWithCleanup, appendChild, AS_IS} from 'unconscious';
import {auxSmallScreen, EVENT_BUS} from "../states.js";
import {closeMenu, openMenu} from "./Layer.js";
import {ONCE_EVENT} from "@roj234/shared";

/**
 * @typedef {Object} WindowState
 * @property {string} id
 * @property {HTMLElement} root
 * @property {HTMLElement} element
 * @property {(boolean) => void} [onFocus]
 * @property {() => ?boolean} [onBack]
 * @property {boolean} resizable
 * @property {boolean} minimized
 * @property {boolean} active
 * @property {JSX.Element} icon
 * @property {JSX.Element} title
 */

const MINIMIZED = "-min";
const MAXIMIZED = '-max';
const TRANSITION = '-closing';
const DRAGGING = '-dragging';
const RESIZING = '-resizing';

/** 当前已打开的窗口：id -> state */
const windows = new Map();

/** 响应式窗口列表，供任务栏监听 */
const windowList = $state([]);

/** @type {?WindowState} */
let focusedWindow;

/** 自增的 z-index 基准 */
let topZ = 0;

const syncList = () => { windowList.value = [...windows.values()]; };

export const getWindow = (id) => windows.get(id);

const container = <div className="MDI" />;

/** 由 FloatingWindow 在创建好 DOM 后调用，注册到管理器 */
const registerWindow = (id, state) => {
	windows.set(id, state);
	syncList();
};

/**
 * 把指定窗口置顶并获得焦点。若活动窗口未变化则不触发任务栏重渲染。
 * @param {WindowState | string} w
 */
export const focusWindow = (w) => {
	if (typeof w === 'string') w = windows.get(w);
	if (!w || focusedWindow === w) return;

	focusedWindow?.onFocus?.(false);
	w.root.style.zIndex = ++topZ;
	w.onFocus?.(true);
	focusedWindow = w;
	$update(windowList);
};

/**
 * @param {WindowState | string} w
 */
function syncFocused(w) {
	if (focusedWindow === w) {
		w.onFocus?.(false);
		focusedWindow = null;
		let topZ = -1;
		for (const win of windows.values()) {
			if (win.root.classList.contains(MINIMIZED)) continue;
			const z = +win.root.style.zIndex;
			if (z > topZ) {
				topZ = z;
				win.onFocus?.(true);
				focusedWindow = win;
				$update(windowList);
			}
		}
	}
}

/**
 * 关闭窗口。
 * @param {WindowState | string} w
 */
export const closeWindow = (w) => {
	if (typeof w === 'string') w = windows.get(w);
	if (!w) return;

	const el = w.root;
	el.classList.add(TRANSITION);
	const end = () => el.remove(w.reuse);
	el.addEventListener('animationend', end);
	setTimeout(end, 160);

	windows.delete(w.id);
	EVENT_BUS.post(['closeWindow', w.id], w);
	syncList();
	syncFocused(w);
};

/**
 * 最小化窗口。
 * @param {WindowState} w
 */
const minimizeWindow = (w) => {
	const el = w.root;
	const classList = el.classList;
	if (!classList.contains(MINIMIZED)) {
		classList.add(MINIMIZED, TRANSITION);

		const end = () => {
			if (!classList.contains(MINIMIZED)) return;

			el.removeEventListener('animationend', end);
			classList.remove(TRANSITION);
			$update(windowList);
			syncFocused(w);
		};
		el.addEventListener('animationend', end);
		setTimeout(end, 160);
	}
};

/**
 * 从最小化状态还原并置顶。
 * @param {WindowState} w
 */
const restoreWindow = (w) => {
	const classList = w.root.classList;
	if (classList.contains(MINIMIZED)) {
		classList.remove(MINIMIZED, TRANSITION);
		$update(windowList);
	}
	focusWindow(w);
};

/**
 * 切换最大化（仅 resizable 窗口可用）。
 * @param {WindowState} w
 */
const toggleMaximize = (w) => {
	if (!w?.resizable) return;
	$update(windowList);
	return w.root.classList.toggle(MAXIMIZED);
};

export const unmaximizeFocusedWindow = () => {
	if (focusedWindow) {
		minimizeWindow(focusedWindow);
		return true;
	}
	return false;
};

const cloneContent = (node) => typeof node === "function" ? $computed(node) : node.cloneNode?.(true) || node;

const MIN_W = 280;
const MIN_H = 200;
const clamp = (v, a, b) => Math.min(Math.max(v, a), b);

/**
 * 打开一个浮动窗口。
 *
 * @param {Object} config
 * @param {JSX.Element} [config.icon] - 图标
 * @param {JSX.Element} [config.title] - 标题
 * @param {JSX.Element} [config.actions] - 标题栏扩展
 * @param {JSX.Element | function(WindowState): JSX.Element} config.element - 内容
 * @param {number} config.width
 * @param {number} config.height
 * @param {boolean} [config.resizable=true] - 是否允许缩放与最大化
 * @returns {WindowState}
 */
export const openWindow = ({
	id, icon, title,
	actions,
	element,
	width = 1024, height = 768,
	dock,
	resizable = true,
	reuse,
}) => {
	mountTaskbar();

	const w = getWindow(id);
	if (w) { restoreWindow(w); return w; }

	if (icon == null) {
		icon = title[0];
		title = title.slice(1);
	}

	/** @type {WindowState} */
	const state = {
		id, icon, title, resizable, reuse,
		active: true,
		element: null,
	};

	let maxBtn;

	const handleMaximize = () => {
		if (!state.resizable) return;
		const maximized = toggleMaximize(state);
		maxBtn.className = (maximized ? 'ri-checkbox-multiple-blank-line' : 'ri-stop-line')+" ghost";
	};

	const startDrag = (e) => {
		closeMenu();
		let captureTarget = e.target;
		if (!root.contains(captureTarget)) captureTarget = root;
		captureTarget.setPointerCapture(e.pointerId);

		const classList = root.classList;
		if (classList.contains(MAXIMIZED)) {
			classList.remove(MAXIMIZED);

			maxBtn.className = 'ri-stop-line ghost';

			const wpx = root.offsetWidth;
			root.style.left = clamp(e.clientX - wpx / 2, 0, innerWidth - wpx) + 'px';
			root.style.top = '0';
		}

		const baseLeft = parseFloat(root.style.left) || 0;
		const baseTop = parseFloat(root.style.top) || 0;
		const startX = e.clientX, startY = e.clientY;

		classList.add(DRAGGING);

		const onMove = (ev) => {
			// 保证标题留在视口内
			const nx = clamp(baseLeft + (ev.clientX - startX), -root.offsetWidth + 80, innerWidth - 80);
			const ny = clamp(baseTop + (ev.clientY - startY), 0, innerHeight - 35);
			root.style.left = nx + 'px';
			root.style.top = ny + 'px';
		};
		const onUp = (e) => {
			captureTarget.removeEventListener('pointermove', onMove);
			classList.remove(DRAGGING);
			captureTarget.releasePointerCapture(e.pointerId);
		};
		captureTarget.addEventListener('pointermove', onMove);
		captureTarget.addEventListener('pointerup', onUp, ONCE_EVENT);
		e.preventDefault();
	};

	const startResize = (e) => {
		let captureTarget = e.target;
		if (!root.contains(captureTarget)) captureTarget = root;
		captureTarget.setPointerCapture(e.pointerId);
		const baseW = root.offsetWidth;
		const baseH = root.offsetHeight;
		const startX = e.clientX, startY = e.clientY;

		root.classList.add(RESIZING);

		const onMove = (ev) => {
			const nw = clamp(baseW + (ev.clientX - startX), MIN_W, innerWidth);
			const nh = clamp(baseH + (ev.clientY - startY), MIN_H, innerHeight);
			root.style.width = nw + 'px';
			root.style.height = nh + 'px';
		};
		const onUp = (e) => {
			captureTarget.removeEventListener('pointermove', onMove);
			root.classList.remove(RESIZING);
			captureTarget.releasePointerCapture(e.pointerId);
		};
		captureTarget.addEventListener('pointermove', onMove);
		captureTarget.addEventListener('pointerup', onUp, ONCE_EVENT);
		e.preventDefault(); // 防止触发 selection 行为
	};

	const handleMenu = e => {
		e.preventDefault();
		const isMaximized = root.classList.contains(MAXIMIZED);
		openMenu(e, element, [
			{ icon: "ri-checkbox-multiple-blank-line", label: "还原", act: handleMaximize, disabled: !isMaximized },
			{ icon: "ri-drag-move-2-fill", label: "移动", act: startDrag, disabled: isMaximized },
			{ icon: "ri-arrow-right-down-long-line", label: "大小", act: startResize, disabled: isMaximized },
			{ icon: "ri-subtract-line", label: "最小化", act: () => minimizeWindow(state) },
			{ icon: "ri-stop-line", label: "最大化", act: handleMaximize, disabled: isMaximized },
			{ sep: true },
			{ icon: "ri-close-line", label: "关闭", act: () => closeWindow(state) },
		]);
	};

	const count = windowList.length || 0;
	const offset = (count % 6) * 28;

	const iw = innerWidth, ih = innerHeight;

	if (width <= 1) width = iw * width;
	else if (width > iw) width = iw;

	if (height <= 1) height = ih * height;
	else if (height > ih) height = ih;

	if (typeof element === "function") {
		element = element(state);
		if (element.element) {
			state.onFocus = element.onFocus;
			state.onBack = element.onBack;
			actions ??= element.actions;
			state.title ??= element.title;
			element = element.element;
		}
	}

	let top, left;
	if (dock) {
		top = 0;
		left = dock === 'right' ? innerWidth - width : 0;
		height = ih;
	} else {
		left = clamp((iw - width) / 2 + offset, 0, iw - 120);
		top = clamp((ih - (height || 0.5 * ih)) / 2 + offset, 0, ih - 120);
	}

	const pos = id.indexOf(':');
	const className = pos > 0 ? id.slice(0, pos) : id;

	const root = (
		<div className="window"
			 style={`left:${left}px;top:${top}px;width:${width}px;height:${height?height+'px':'auto'};`}
			 onPointerDown={() => focusWindow(state)}>
			<div className="win-header">
				<span className="-left" onContextMenu={handleMenu}>
					<span className="icon center" onClick={handleMenu}>{cloneContent(icon)}</span>
					<span className="title" onPointerDown.left={startDrag} onDblClick={handleMaximize}>{cloneContent(state.title)}</span>
				</span>
				<span className="controls">
					<span className="-act">{actions}</span>
					<button className="ri-subtract-line ghost" title="最小化"
							onClick={() => minimizeWindow(state)}></button>
					{resizable &&
						<button ref={maxBtn} className="ri-stop-line ghost" title="最大化" onClick={handleMaximize}></button>}
					<button className="ri-close-line" title="关闭" onClick={() => closeWindow(state)}></button>
				</span>
			</div>
			<div className={"win-body "+className}>{element}</div>
			{resizable && <div className="-resize" onPointerDown.left={startResize}></div>}
		</div>
	);

	state.element = element;
	state.root = root;
	registerWindow(id, state);
	EVENT_BUS.post(['openWindow', id], state);
	focusWindow(state);
	if (auxSmallScreen) handleMaximize();
	container.append(root);
	return state;
};

let mounted = false;
let taskbarTimer;

const Taskbar = () => {
	const app = document.body;
	$watchWithCleanup($computed(() => windowList.length > 0), () => {
		clearTimeout(taskbarTimer);
		taskbarTimer = setTimeout(() => app.classList.remove('taskbar-transition'), 250);
		app.classList.toggle('taskbar-open', windowList.length > 0);
		app.classList.add('taskbar-transition');
	});

	return (
		<aside className="taskbar">
			{$foreach(windowList, w => {
				return <div
					className={'item' + (w.root.className.slice(6)) + (w === focusedWindow ? ' active' : '')}
					onClick={() => {
						if (w.root.classList.contains(MINIMIZED)) restoreWindow(w);
						else if (w === focusedWindow) minimizeWindow(w);
						else focusWindow(w);
					}}>
					<span className="icon">{cloneContent(w.icon)}</span>
					<span className="label">{cloneContent(w.title)}</span>
					<button className="ri-close-line" title="关闭" onClick.stop={() => closeWindow(w.id)}></button>
				</div>
			}, AS_IS, {
				onReuse(node, w) {
					node.className = 'item' + (w.root.className.slice(6)) + (w === focusedWindow ? ' active' : '');
				}
			})}
		</aside>
	);
};

/** 挂载任务栏 */
const mountTaskbar = () => {
	if (mounted) return;
	mounted = true;
	const body = document.body;
	appendChild(body, <Taskbar/>);
	appendChild(body, container);

	body.addEventListener('pointerdown', ({target}) => {
		if (target.isConnected && focusedWindow && !target.closest('.MDI,.taskbar,.menu')) {
			focusedWindow.onFocus?.(false);
			focusedWindow = null;
			$update(windowList);
		}
	});
};