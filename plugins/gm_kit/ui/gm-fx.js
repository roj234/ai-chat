import {registerElementRenderer} from "/src/markdown/renderer.js";
import {ONCE_EVENT} from "@roj234/shared";
import "./gm-fx.css";

function playFX(type) {
	if (type === 'shake') {
		const target = document.body;
		target.classList.remove('gm-fx-shake');
		target.offsetWidth; // 强制重排以重新触发动画
		target.classList.add('gm-fx-shake');
		target.addEventListener(
			'animationend',
			() => target.classList.remove('gm-fx-shake'),
			ONCE_EVENT
		);
	}
}

class GMScriptFX extends HTMLElement {
	constructor() {
		super();
		this.classList.add('gm-pill');
	}

	onClose(options) {
		if (!options.conversation) return;

		const type = this.getAttribute('type') || 'shake';
		this.textContent = `✦ ${type}`;

		const trigger = () => playFX(type);
		this.addEventListener('click', trigger);
		if (options.stream) trigger();
	}
}

customElements.define( 'gm-fx', GMScriptFX);
registerElementRenderer('fx', () => new GMScriptFX, true);