import {config, EVENT_BUS, lastScrollDirectionIsUp, runningConversations} from '/src/states.js';
import {DI_messageContainer} from '/src/hooks.js';
import {$cleanup, unconscious} from 'unconscious';
import * as md from '@roj234/mdstream';
import './gm-director.css';

type Options = AiChat.MarkdownRendererOptions & md.ParserOptions;
type Attrs = Record<string, string>;
type ElementPrefetch = (attrs: Attrs, options: Options) => void | Promise<void>;
type FencePrefetch = (code: string, language: string, options: Options) => void | Promise<void>;
const elements = new Map<string, ElementPrefetch>();
const fences = new Map<string, FencePrefetch>();

// 预取只负责启动任务；缓存和正式渲染时的复用由注册者负责。
export function registerElementPrefetch(tag: string, callback: ElementPrefetch) {
	elements.set(tag, callback);
	return () => { if (elements.get(tag) === callback) elements.delete(tag); };
}

export function registerCodeFencePrefetch(language: string, callback: FencePrefetch) {
	fences.set(language, callback);
	return () => { if (fences.get(language) === callback) fences.delete(language); };
}

async function prefetch(start: () => void | Promise<void>) {
	try { await start(); } catch (e) { console.error('GM prefetch', e); }
}

const active = new Map<number, Set<Director>>();
const owners = new WeakMap<HTMLElement, Director>();
const controls = ['pace', 'pause'];

EVENT_BUS.on('mdRender', (renderer: md.Renderer, _, options: Options, dom: HTMLElement) => {
	// 重试时原生 replaceChildren 不一定经过 $dispose。
	owners.get(dom)?.abort();
	if (!options.conversation?.activatedModules?.has('MultimediaGeneration') || options.noHighlight || dom.closest('.think')) return renderer;
	const tags = options.allowedTags;
	if (tags) {
		options.allowedTags = [...tags, ...controls];
		options.voidTags = new Set([...(options.voidTags ?? md.VOID_TAGS), 'pause']);
	}
	return new Director(renderer, options, dom);
});

EVENT_BUS.on('loopResp', (conv: AiChat.Conversation) => {
	const group = active.get(conv.id);
	if (group) return Promise.all(Array.from(group, d => d.finished));
});

const rates = new Map([['slow', 0.5], ['normal', 1], ['medium', 1], ['fast', 2]]);
const blocks = new Set<number>([
	md.PARAGRAPH, md.LIST_ITEM, md.CODE_FENCE, md.CODE_BLOCK, md.TABLE_ROW, md.EQUATION_BLOCK,
	md.HEADING_1, md.HEADING_2, md.HEADING_3, md.HEADING_4, md.HEADING_5, md.HEADING_6
]);

type Frame = {
	type: number;
	tag?: string;
	control?: boolean;
	attrs?: Attrs;
	previous?: number;
	instant?: boolean;
	fence?: {language: string, callback: FencePrefetch, text: string};
};

type Op =
	| ['begin', number, string?] | ['attr', string, string] | ['text', string, number]
	| ['commit', number] | ['discard', number, number?]
	| ['speed', number] | ['pause', number?] | ['break']
	| ['instant', Frame] | ['endInstant'];

export class Director implements md.Renderer {
	#renderer: md.Renderer;
	#options: Options;
	#dom: HTMLElement;
	#signal?: AbortSignal;
	#resolve!: () => void;
	readonly finished = new Promise<void>(resolve => this.#resolve = resolve);
	#disposed = false;
	#controls?: HTMLElement;
	#next?: HTMLButtonElement;
	#position?: string;

	// 解析侧只写队列，不修改播放器当前的速度或暂停状态。
	#stack: Frame[] = [];
	#pending?: Frame;
	#base = Number(config.renderCPS) > 0 ? Number(config.renderCPS) : 24;
	#speed = this.#base;
	#queue: Op[] = [];
	#head = 0;

	#cps = this.#base;
	#credit = 0;
	#last = 0;
	#raf?: number;
	#timer?: number;
	#paused = false;
	#instant = 0;
	#forward = false;
	#skip = false;

	constructor(renderer: md.Renderer, options: Options, dom: HTMLElement) {
		this.#renderer = renderer;
		this.#options = options;
		this.#dom = dom;
		// 历史消息仍然吞掉控制标签，但不播放、不预取、不参与 loopResp。
		if (!options.stream) {
			this.#skip = true;
			return;
		}
		const id = options.conversation!.id;
		let group = active.get(id);
		if (!group) active.set(id, group = new Set());
		group.add(this);
		owners.set(dom, this);

		const bar = this.#controls = document.createElement('div');
		bar.className = 'gm-director';
		bar.style.cssText = 'position:absolute;right:0;top:100%;margin-top:0;z-index:1';
		if (getComputedStyle(dom).position === 'static') {
			this.#position = dom.style.position;
			dom.style.position = 'relative';
		}
		const next = this.#next = document.createElement('button');
		const skip = document.createElement('button');
		next.type = skip.type = 'button';
		next.textContent = '快进';
		skip.textContent = '跳过';
		next.onclick = () => {
			if (this.#paused) this.#resume();
			else {
				this.#forward = true;
				this.#flush();
			}
		};
		skip.onclick = () => { this.skip = true; };
		bar.append(next, skip);
		dom.prepend(bar);
		$cleanup(bar, () => this.abort());

		this.#signal = runningConversations.get(id)?.abort.signal;
		if (this.#signal?.aborted) this.#onStop();
		else this.#signal?.addEventListener('abort', this.#onStop, {once: true});
	}

	get skip() { return this.#skip; }
	set skip(value: boolean) {
		if (!value || this.#skip || this.#disposed) return;
		this.#skip = true;
		if (this.#controls) this.#controls.style.display = 'none';
		this.#resume();
	}

	// 请求停止后仍可能收到 parser.end()，保留直通渲染，但不再阻塞请求。
	#onStop = () => {
		this.skip = true;
		this.#release();
	};

	#release() {
		this.#signal?.removeEventListener('abort', this.#onStop);
		const id = this.#options.conversation!.id;
		const group = active.get(id);
		if (group?.delete(this) && !group.size) active.delete(id);
		this.#resolve();
	}

	abort() {
		if (this.#disposed) return;
		this.#disposed = true;
		if (this.#raf !== undefined) cancelAnimationFrame(this.#raf);
		clearTimeout(this.#timer);
		this.#pending = undefined;
		this.#stack.length = this.#queue.length = 0;
		this.#release();
		if (owners.get(this.#dom) === this) owners.delete(this.#dom);
		if (this.#position !== undefined) this.#dom.style.position = this.#position;
		this.#controls?.remove();
	}

	beginToken(type: number, marker?: string) {
		if (this.#disposed) return;
		this.#commitAttrs();
		const frame: Frame = {type};
		this.#stack.push(frame);
		if (type === md.HTML_ELEMENT) {
			frame.tag = marker;
			frame.control = marker === 'pause' || marker === 'pace';
		}
		const collect = type === md.CODE_FENCE ? fences.size > 0 : frame.tag && elements.has(frame.tag);
		if (frame.control || (this.#options.stream && collect)) {
			this.#pending = frame;
			frame.attrs = Object.create(null);
			// mdstream 同步发完全部属性。即使输入恰好停在 >，也立即启动元素预取。
			if (frame.tag && !frame.control) queueMicrotask(() => {
				if (this.#pending === frame) this.#commitAttrs();
			});
		} else this.#push(['begin', type, marker]);
	}

	attr(name: string, value: string) {
		if (this.#disposed) return;
		if (this.#pending) this.#pending.attrs![name] = value;
		else this.#push(['attr', name, value]);
	}

	#commitAttrs() {
		const frame = this.#pending;
		if (!frame) return;
		this.#pending = undefined;
		const attrs = frame.attrs!;
		if (frame.tag === 'pause') {
			const ms = Number(attrs.ms);
			this.#push(['pause', Number.isFinite(ms) ? Math.max(0, ms) : undefined]);
			return;
		}
		if (frame.tag === 'pace') {
			const speed = attrs.speed ?? Object.keys(attrs)[0];
			if (speed === 'instant') {
				frame.instant = true;
				this.#push(['instant', frame]);
			} else {
				frame.previous = this.#speed;
				const cps = Number(attrs.cps);
				this.#speed = Number.isFinite(cps) && cps > 0 ? cps : this.#base * (rates.get(speed) ?? 1);
				this.#push(['speed', this.#speed]);
			}
			return;
		}
		if (frame.type === md.CODE_FENCE) {
			const language = (attrs[md.LANG] ?? '').split(' ', 1)[0];
			const callback = fences.get(language);
			if (callback) {
				frame.fence = {language, callback, text: ''};
				return;
			}
		} else {
			const callback = elements.get(frame.tag!);
			if (callback) void prefetch(() => callback({...attrs}, this.#options));
		}
		this.#open(frame);
	}

	#open(frame: Frame) {
		this.#push(['begin', frame.type, frame.tag]);
		for (const [key, value] of Object.entries(frame.attrs!)) this.#push(['attr', key, value]);
	}

	append(text: string, token: number) {
		if (this.#disposed) return;
		this.#commitAttrs();
		const frame = this.#stack.at(-1)!;
		if (frame.fence) frame.fence.text += text;
		else if (text) {
			if (frame.control) token = this.#stack.findLast(f => !f.control)!.type;
			this.#push(['text', text, token]);
		}
	}

	commitToken(type: number) {
		this.#close(type, false);
	}

	discardToken(type: number, depth?: number) {
		this.#close(type, true, depth);
	}

	#close(type: number, discard: boolean, depth?: number) {
		if (this.#disposed) return;
		this.#commitAttrs();
		const index = this.#stack.length - 1 - (depth ?? 0);
		const [frame] = this.#stack.splice(index, 1);
		if (frame.control) {
			if (frame.instant) {
				frame.instant = false; // 放行队首屏障，整段在同一帧内回放
				this.#push(['endInstant']);
			} else if (frame.previous !== undefined) {
				this.#speed = frame.previous;
				this.#push(['speed', this.#speed]);
			}
			return;
		}
		if (frame.fence) {
			if (discard) return;
			const {callback, language, text} = frame.fence;
			void prefetch(() => callback(text, language, this.#options));
			this.#open(frame);
			if (text) this.#push(['text', text, type]);
		}
		if (discard) {
			// undefined 表示删除节点，0 表示仅剥掉外壳；隐藏的控制标签不计入深度。
			if (depth !== undefined) depth = this.#stack.slice(index).filter(f => !f.control).length;
			this.#push(['discard', type, depth]);
		} else {
			this.#push(['commit', type]);
			if (blocks.has(type)) this.#push(['break']);
		}
	}

	#push(op: Op) {
		if (this.#disposed) return;
		const last = this.#queue.at(-1);
		if (last?.[0] === 'text' && op[0] === 'text' && last[2] === op[2]) last[1] += op[1];
		else this.#queue.push(op);
		if (this.#paused || this.#raf !== undefined) return;
		if (this.#skip) this.#flush();
		else this.#schedule();
	}

	#schedule() {
		if (!this.#last) this.#last = performance.now();
		this.#raf = requestAnimationFrame(this.#flush);
	}

	#resume = () => {
		clearTimeout(this.#timer);
		this.#paused = false;
		if (this.#next) this.#next.textContent = '快进';
		this.#flush();
	};

	#flush = () => {
		if (this.#disposed) return;
		if (this.#raf !== undefined) cancelAnimationFrame(this.#raf);
		this.#raf = undefined;
		const now = performance.now();
		if (this.#last) this.#credit += Math.min(100, now - this.#last);
		this.#last = now;
		// 模型可能早已结束输出，播放积压的正文时仍需跟随滚动。
		const list = DI_messageContainer;
		const follow = this.#controls && list && !unconscious(lastScrollDirectionIsUp) && list.scrollHeight - list.clientHeight - list.scrollTop < 30;
		const head = this.#head;
		const credit = this.#credit;
		try {
			this.#play();
			if (follow && (head !== this.#head || credit !== this.#credit || this.#disposed)) list.vl?.scrollTo(Number.MAX_SAFE_INTEGER);
		} catch (e) {
			this.abort(); // 异步回放异常不能卡住 loopResp
			throw e;
		}
		if (this.#head === this.#queue.length) {
			this.#head = this.#queue.length = 0;
		} else if (this.#head >= 1024) {
			this.#queue.splice(0, this.#head);
			this.#head = 0;
		}
		// 暂停、等待输入或 instant 闭合期间不积攒播放时间。
		if (this.#raf === undefined) this.#last = this.#credit = 0;
	};

	#play() {
		const renderer = this.#renderer;
		while (this.#head < this.#queue.length) {
			const op = this.#queue[this.#head];
			switch (op[0]) {
				case 'begin': renderer.beginToken(op[1], op[2]); break;
				case 'attr': renderer.attr(op[1], op[2]); break;
				case 'discard': renderer.discardToken(op[1], op[2]); break;
				case 'commit':
					renderer.commitToken(op[1]);
					if (op[1] === md.DOCUMENT) return this.abort();
					break;
				case 'speed': this.#cps = op[1]; break;
				case 'instant':
					if (op[1].instant) return;
					this.#instant++;
					break;
				case 'endInstant': this.#instant--; break;
				case 'break':
					if (!this.#instant && this.#forward) {
						this.#forward = false;
						this.#credit = 0;
					}
					break;
				case 'pause':
					if (this.#instant || this.#skip || op[1] === 0) break;
					this.#head++;
					this.#forward = false;
					this.#paused = true;
					this.#next!.textContent = '继续';
					if (op[1] !== undefined) this.#timer = window.setTimeout(this.#resume, op[1]);
					return;
				case 'text': {
					const text = op[1];
					if (this.#skip || this.#forward || this.#instant) {
						renderer.append(text, op[2]);
						break;
					}
					// 按 Unicode 码点消费毫秒预算，跨 pace 时保留不足一字的时间。
					const cost = 1000 / this.#cps;
					let n = 0;
					while (n < text.length && this.#credit >= cost) {
						n += text.codePointAt(n)! > 0xffff ? 2 : 1;
						this.#credit -= cost;
					}
					if (n) renderer.append(text.slice(0, n), op[2]);
					if (n < text.length) {
						if (n) op[1] = text.slice(n);
						return this.#schedule();
					}
					break;
				}
			}
			this.#head++;
		}
	}
}
