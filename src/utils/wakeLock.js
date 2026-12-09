import {auxMainlyTouch} from "../states.js";

/**
 * @type {AudioContext|Promise<WakeLockSentinel>|WakeLockSentinel}
 */
let wakelock;
/**
 *
 * @param {boolean} active
 */
export const setWakeLock = (active) => {
	if (auxMainlyTouch && navigator.wakeLock) {
		if (!active === !wakelock) return;

		if (active) {
			const request = wakelock = navigator.wakeLock.request();
			request.then(lock => {
				if (wakelock === request) wakelock = lock;
				else lock.release();
			}, () => {
				if (wakelock === request) wakelock = null;
			});
		} else {
			if (!(wakelock instanceof Promise)) wakelock.release();
			wakelock = null;
		}
	} else {
		if (!wakelock) {
			if (!active) return;

			wakelock = new AudioContext();

			const src = wakelock.createBufferSource();
			const buffer = wakelock.createBuffer(1, 1000, 8000);
			const data = buffer.getChannelData(0);
			for (let i = 0; i < data.length; i++) {
				data[i] = 0.0005 * Math.sin((2 * Math.PI * i / 1000));
			}
			src.buffer = buffer;
			src.loop = true;
			src.connect(wakelock.destination);
			src.start();
		}
		if (active) wakelock.resume();
		else wakelock.suspend();
	}
}
