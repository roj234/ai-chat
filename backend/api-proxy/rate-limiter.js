
// =============================================================================
// Rate limiter — 滑动窗口
// =============================================================================

class RPMLimiter {
	#windowMs;
	#hits = [];
	#head = 0;
	#tokens = 0;

	constructor(windowMs) {
		this.#windowMs = windowMs;
	}

	rpm(rpm) {
		const now = Date.now();
		const cutoff = now - this.#windowMs;

		while (this.#head < this.#hits.length && this.#hits[this.#head].time <= cutoff) {
			const state = this.#hits[this.#head++];
			state.stale = true;
			this.#tokens -= state.tokens ?? 0;
		}
		if (this.#head && this.#head * 2 >= this.#hits.length) {
			this.#hits = this.#hits.slice(this.#head);
			this.#head = 0;
		}
		if (this.#hits.length - this.#head >= rpm) return false;

		const state = {time: now};
		this.#hits.push(state);
		return state;
	}

	tpm(tpm, state, tokens) {
		const next = this.#tokens - (state.tokens ?? 0) + tokens;
		if (state.stale || next > tpm) return false;
		this.#tokens = next;

		state.tokens = tokens;
		return true;
	}
}

const LIMITER = Symbol("RateLimiter-RPM");

export const getRPMLimit = opt => opt[LIMITER] ??= new RPMLimiter(60000);
