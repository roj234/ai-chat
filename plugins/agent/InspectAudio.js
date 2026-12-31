import {ContentPart, prefixTitle} from "/src/toolset.js";
import {getFileSystem} from "./Mounts.js";
import {inspect} from "@roj234/util-inspect";

import LameWorker from './LameWorker.js?worker';

let worker;
let workerTimeout;

/**
 * @type {AiChat.FunctionTool}
 */
export const InspectAudio = {
	name: 'InspectAudio',
	description: 'Reads an audio file or segment. Times are in seconds. Set duration=0 for metadata only.',
	parameters: {
		type: 'object',
		properties: {
			path: { type: 'string' },
			start: { type: 'number', default: 0 },
			duration: { type: 'number', default: 30, minimum: 0, maximum: 90 }
		},
		required: ['path']
	},
	title: prefixTitle("听"),

	async script({ path, start = 0, duration = 30 }, resp, conv) {
		const [relPath, fs] = await getFileSystem(path, conv);
		const AVCodec = await import("./AVCodec.js");
		if (duration === 0) {
			const metadata = await AVCodec.getMetadata(fs, relPath);
			return inspect(metadata);
		} else {
			const [buffers, length] = await AVCodec.sliceAudio(fs, relPath, start, duration);
			const sampleRate = 48000;

			const context = new OfflineAudioContext(
				1,
				Math.max(1, Math.round(length * sampleRate)),
				sampleRate
			);

			for (const {buffer, timestamp} of buffers) {
				const source = context.createBufferSource();
				source.buffer = buffer;
				source.connect(context.destination);
				source.start(Math.max(0, timestamp - start), Math.max(0, start - timestamp));
			}

			const pcm = (await context.startRendering()).getChannelData(0);
			clearTimeout(workerTimeout);
			worker ??= new LameWorker({ name: "Lame MP3 Encoder" });

			try {
				const blob = await new Promise((resolve, reject) => {
					worker.onmessage = e => resolve(e.data);
					worker.onerror = reject;
					worker.postMessage({ pcm, sampleRate }, [pcm.buffer]);
				});

				workerTimeout = setTimeout(() => {
					worker.terminate();
					worker = null;
				}, 120000);

				return new ContentPart().audio(blob);
			} catch (e) {
				worker.terminate();
				worker = null;
				throw e;
			}
		}
	}
};
