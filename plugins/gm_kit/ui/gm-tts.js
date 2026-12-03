import {registerElementRenderer} from "/src/markdown/renderer.js";
import {config} from "/src/states.js";
import {fileAccess} from "/plugins/agent/index.js";
import {base64Encode} from "@roj234/shared/base64";
import {SHA256} from "unconscious/common/SHA256.js";
import {GLOBAL_SETTINGS} from "/src/settings.js";
import {$cleanup} from "unconscious";
import {prettyError} from "/src/utils/utils.js";
import {encodeOgg} from "../VoiceMuxer.js";
import "./gm-tts.css";

const readFile = fileAccess("readRaw");
const writeFile = fileAccess("writeRaw");

const TTS = async (text, voice, conv) => {
	const contentHash = base64Encode(new Uint8Array(new SHA256().update(voice).update(text).digest('arraybuffer')), true);
	const contentAddress = '~/rpm/.cache/voice/'+contentHash+'.ogg';

	return readFile({path: contentAddress}, {}, conv).catch(async error => {
		const endpoint = config.mg_tts_base;
		if (!endpoint) throw '未配置语音生成API';

		const r = await fetch(endpoint+'/audio/speech', {
			method: 'POST',
			headers: {'Content-Type': 'application/json'},
			body: JSON.stringify({
				model: config.mg_tts_model,
				input: text,
				voice,
				response_format: 'ogg'
			})
		});

		if (!r.ok) {
			let message = await r.text();
			try {
				message = JSON.parse(message);
			} catch {}
			throw new Error(message);
		}

		const audio = await r.blob();
		let compressed = audio;

		try {
			const ac = new AudioContext();
			const ab = await ac.decodeAudioData(await audio.arrayBuffer());
			compressed = await encodeOgg(ab);
		} catch {}

		await writeFile({
			path: contentAddress,
			content: compressed,
			ignoreWP: true
		}, {}, conv);

		return compressed;
	});
}

class TTSQueue {
	#queue = [];
	/** @type {null | { audio: HTMLAudioElement, onState: function }} */
	#current;

	play(task) {
		this.#queue.push(task);
		if (!this.#current) this.#next();
	}

	stop() {
		this.#queue.length = 0;
		const task = this.#current;
		if (task){
			task.audio.pause();
			task.audio.currentTime = 0;
			task.onState('idle');
			this.#current = null;
		}
	}

	async #next() {
		const task = this.#queue.shift();
		if (!task) {this.#current = null;return;}

		const audio = await task.prepare();
		if (!audio) return this.#next();

		this.#current = { audio, onState: task.onState };
		task.onState('playing');
		audio.currentTime = task.time || 0;

		audio.onended = () => {
			if (this.#current?.audio === audio) {
				task.onState('idle');
				this.#next();
			}
		};
		audio.onerror = () => {
			task.onState('error');
			if (this.#current?.audio === audio) {
				this.#next();
			}
		};
		audio.play().catch(() => {
			task.onState('idle');
			if (this.#current?.audio === audio) {
				this.#next();
			}
		});
	}
}

class GMScriptTTS extends HTMLElement {
	#ttsAudio = null;
	#ttsPromise = null;

	/**
	 * @param {AiChat.MarkdownRendererOptions} options
	 */
	onClose(options) {
		const text = this.textContent.trim();
		if (!text || !options.conversation?.activatedModules?.has("MultimediaGeneration")) return;

		const voice = this.getAttribute('voice') || charToVoice[this.getAttribute('char')];

		const btn = <button className="-say" title={'让'+voice+'朗读'} onClick={e => {
			const b = btn.matches('.-can');
			ttsQueue.stop();
			if (b) ttsQueue.play({ prepare, onState: setState });
		}} />;

		let firstPos;
		const contentEl = <span className="-txt" onPointerDown={e => {
			firstPos = { x: e.clientX, y: e.clientY };
		}} onClick={e => {
			// 如果是在拖拽或双击选中文字，不触发跳转
			const f = firstPos;
			firstPos = null;
			if (f && Math.hypot(e.clientX - f.x, e.clientY - f.y) > 5) return;

			const selection = getSelection();
			if (!selection.isCollapsed) return;

			if (/*this.#ttsAudio*/btn.matches('.ri-stop-fill')) {
				const ratio = this.#computeClickPercent(e.clientX, e.clientY, contentEl);
				if (ratio > 0) {
					ttsQueue.stop();
					ttsQueue.play({ prepare, onState: setState, time: ratio * this.#ttsAudio.duration });
				}
			}
		}} />;

		contentEl.replaceChildren(...this.childNodes);
		this.replaceChildren(btn, contentEl);

		const setState = (state) => {
			if (state === 'loading') btn.className = '-say spinner';
			else if (state === 'playing') btn.className = '-say ri-stop-fill';
			else if (state === 'error') btn.className = '-say ri-error-warning-fill -can';
			else btn.className = '-say ri-play-fill -can';
		};
		setState('idle');

		const prepare = async () => {
			if (this.#ttsAudio) return this.#ttsAudio;

			setState('loading');
			btn.replaceChildren();

			const url = await (this.#ttsPromise ??= (TTS(text, voice, options.conversation).then(b => {
				$cleanup(this, () => b.revokeUrl());
				return b.toUrl();
			}, err => {
				this.#ttsPromise = null;
				setState('error');
				btn.replaceChildren(<div className="tooltip">{prettyError(err)}</div>);
			})));

			if (!url) return null;

			const audio = this.#ttsAudio = new Audio(url);
			audio.ontimeupdate = e => {
				this.style.setProperty('--p', audio.currentTime / audio.duration);
			}
			return audio;
		};

		if (options.stream) ttsQueue.play({ prepare, onState: setState });
	}

	/**
	 * @param {number} clientX
	 * @param {number} clientY
	 * @param {HTMLElement} contentEl
	 * @return {number}
	 */
	#computeClickPercent(clientX, clientY, contentEl) {
		const rects = Array.from(contentEl.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
		const pos = rects.findIndex(
			(r) => clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom
		);
		if (pos === -1) return -1;

		let left = 0;
		for (let i = 0; i < pos; i++) left += rects[i].width;

		let width = left;
		for (let i = pos; i < rects.length; i++) width += rects[i].width;

		const target = rects[pos];
		left += Math.min(Math.max(clientX - target.left, 0), target.width);

		return left / width;
	}
}

const ttsQueue = new TTSQueue();

// 下次一定
const charToVoice = {};

customElements.define('gm-tts', GMScriptTTS);
registerElementRenderer('say', () => new GMScriptTTS);

GLOBAL_SETTINGS.push({
	id: "mg_tts_base",
	_tab: "tools",
	name: <>语音生成API (OpenAI兼容)<span className="spacer" /><a href="https://github.com/roj234/qwen3-audio.cpp"><i className="ri-external-link-line" />服务端</a></>,
	type: "input",
	pattern: /^https?:\/\/.+(\/v1)$/,
	placeholder: "http://localhost:1/v1"
},{
	id: "mg_tts_key",
	_tab: "tools",
	name: "语音生成API密钥",
	type: "secret",
},{
	id: "mg_tts_model",
	_tab: "tools",
	name: "语音生成模型",
	type: "input",
});
