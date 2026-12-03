import {registerElementRenderer} from "/src/markdown/renderer.js";
import {callFileSystemFunc, createFileSystem} from "../../agent/index.js";
import {debugSymbol} from "@roj234/shared";
import {$cleanup, unconscious} from "unconscious";
import {EVENT_BUS, selectedConversation} from "/src/states.js";
import {prettyError} from "/src/utils/utils.js";
import "./gm-audio.css";

class Fader {
	constructor(audio) {
		this.audio = audio;
		this.ctx = new AudioContext();
		this.source = this.ctx.createMediaElementSource(audio);
		this.gain = this.ctx.createGain();
		this.source.connect(this.gain).connect(this.ctx.destination);
		this.gain.gain.value = 0;
	}

	fadeIn(target = 1, seconds = 1) {
		const { ctx, gain } = this;
		const now = ctx.currentTime;
		gain.gain.cancelScheduledValues(now);          // 覆盖上一次未完成的 fade
		gain.gain.setValueAtTime(gain.gain.value, now); // 锚定起点
		gain.gain.linearRampToValueAtTime(Math.min(1, target), now + seconds);
		return new Promise(r => setTimeout(r, seconds * 1000));
	}

	fadeOut(seconds = 1) { return this.fadeIn(0, seconds); }
}

const CACHE = debugSymbol("AudioCache");
EVENT_BUS.on('convCacheClear', conv => {delete conv[CACHE];});

/**
 * @param {'bgm' | 'se'} type
 * @param {string} id
 * @param {AiChat.Conversation} conv
 * @returns {Promise<Blob | null>} 找不到返回 null
 */
async function resolveAudioUrl(type, id, conv) {
	const fs = await createFileSystem(conv.mnt.rpm);
	const key = type+'/'+id;
	return (conv[CACHE]??={})[key] ??= await (await callFileSystemFunc(fs, 'readRaw', {path: key+".mp3", find: "audio"}));
}

const BGM = {
	audio: null,
	currentId: null,
	listeners: new Set(),
	blob: null,

	notify() {
		for (const fn of this.listeners) fn(this.currentId, this.isPlaying());
	},

	isPlaying() {
		return !!(this.audio && !this.audio.paused);
	},

	async play(id, vol, fadeIn = 0.25) {
		if (this.currentId === id && this.audio) {
			this.audio.volume = vol;
			if (this.audio.paused) await this.audio.play().catch(() => {});
			this.notify();
			return true;
		}

		const blob = await resolveAudioUrl('bgm', id, unconscious(selectedConversation));
		if (!blob) return false;

		await this.fader?.fadeOut(fadeIn);
		this.stop();

		this.blob = blob;
		const audio = <audio src={blob.toUrl()} loop onPlay={() => this.notify()} onPause={() => this.notify()} />;
		this.fader = new Fader(audio);
		this.audio = audio;
		this.currentId = id;

		await audio.play().catch(() => {});
		await this.fader.fadeIn(vol, fadeIn);

		return true;
	},

	toggle(id, vol = 0.5) {
		if (this.currentId === id && this.audio) {
			if (this.audio.paused) this.audio.play().catch(() => {});
			else this.audio.pause();
			this.notify();
			return Promise.resolve(true);
		}
		return this.play(id, vol);
	},

	stop() {
		if (this.audio) {
			this.blob.revokeUrl();
			this.audio.pause();
			this.audio.src = '';
			this.audio = null;
			this.fader = null;
		}
		this.currentId = null;
		this.notify();
	}
};

class GMScriptBGM extends HTMLElement {
	#bgmUnsub = null;
	#role;

	constructor(role) {
		super();
		this.#role = role;
		this.classList.add('gm-pill');
	}

	disconnectedCallback() {
		this.#bgmUnsub?.();
		this.#bgmUnsub = null;
	}

	onClose(options) {
		const isBGM = this.#role === 'bgm';
		const isStream = options.stream;

		if (this.hasAttribute('stop')) {
			this.prepend(<span className="ri-volume-mute-line"/>);
			this.title = '停止 BGM';
			this.addEventListener('click', () => BGM.stop());
			if (isStream) BGM.stop();
			return;
		}

		const id = this.getAttribute('id') || '';
		const vol = clampVol(this.getAttribute('vol'), 0.5);
		const fade = parseInt(this.getAttribute('fade'), 10) || 0.25;

		if (!id) return;

		const si = isBGM ? 'ri-music-fill' : 'ri-volume-up-line';

		const icon = <span className={si}/>;
		const label = <span className="tooltip"/>;

		this.title = label.textContent = (isBGM?'BGM':'SE')+`: ${id}`;
		this.replaceChildren(icon, label, id);

		if (isBGM) {
			const syncState = (curId, playing) => {
				this.dataset.playing = String(curId === id && playing);
			};
			BGM.listeners.add(syncState);
			this.#bgmUnsub = () => BGM.listeners.delete(syncState);
			syncState(BGM.currentId, BGM.isPlaying());
		}

		let cachedAudio = null;
		const run = async (toggle) => {
			try {
				if (isBGM) {
					toggle ? await BGM.toggle(id, vol) : await BGM.play(id, vol, fade);
				} else {
					if (!cachedAudio) {
						const blob = await resolveAudioUrl('se', id, options.conversation);
						cachedAudio = blob.toUrl();
						$cleanup(this, () => blob.revokeUrl());
					}

					const audio = new Audio(cachedAudio);
					audio.volume = vol;
					this.dataset.playing = 'true';
					const done = () => { delete this.dataset.playing; };
					audio.onended = done;
					audio.onerror = done;
					audio.play().catch(done);
				}

				icon.className = si;
				delete this.dataset.error;
			} catch (e) {
				this.dataset.error = 1;
				icon.className = "ri-error-warning-line";
				label.textContent = prettyError(e);
			}
		};

		this.addEventListener('click', () => run(true));
		if (isStream) run(false);
	}
}


function clampVol(raw, fallback) {
	const n = parseFloat(raw);
	return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;
}

customElements.define( 'gm-sound', GMScriptBGM);

registerElementRenderer('bgm', () => new GMScriptBGM('bgm'), true);
registerElementRenderer('se', () => new GMScriptBGM('se'), true);