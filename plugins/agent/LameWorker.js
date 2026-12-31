const lameUrl = import.meta.env.DEV ? new URL('/assets/lame.min.mjs', import.meta.url).href : './lame.min.mjs';

self.onmessage = async ({ data: { pcm, sampleRate } }) => {
	const { Mp3Encoder } = await import(/* @vite-ignore */ lameUrl);
	const encoder = new Mp3Encoder(1, sampleRate, 64);
	const samples = new Int16Array(1152);
	const chunks = [];

	for (let i = 0; i < pcm.length; i += samples.length) {
		const count = Math.min(samples.length, pcm.length - i);

		for (let j = 0; j < count; j++) {
			samples[j] = Math.max(-32768, Math.min(32767, pcm[i + j] * 32768));
		}

		const data = encoder.encodeBuffer(samples.subarray(0, count));
		if (data.length) chunks.push(data);
	}

	chunks.push(encoder.flush());

	self.postMessage(new Blob(chunks, { type: "audio/mpeg" }));
};