import {AudioBufferSink, CustomSource, FLAC, Input, MP3, MP4, OGG, WAVE, WEBM} from "mediabunny";
import {LRUCache} from "@roj234/lru-cache";
import {callFileSystemFunc, FS_SOURCE, vfsIdentity} from "./Mounts.js";
import {EVENT_BUS} from "/src/states.js";
import {FSE_NotSupported, throwDOMException} from "/common/pure-utils.js";

/**
 * @type {LRUCache<string, Input<CustomSource>>}
 */
const mediaCache = new LRUCache(10, {
	onEvict(v, k) {
		v.dispose();
	}
});
EVENT_BUS.on('convCacheClear', () => mediaCache.clear());

/**
 * @param {AiChat.FileSystemInstance} fs
 * @param {string} path
 * @return {Promise<import("mediabunny").InputAudioTrack>}
 */
const loadAudio = async (
	fs,
	path,
) => {
	const definition = fs[FS_SOURCE];
	const key = vfsIdentity(definition)+'/'+path;

	/**
	 * @type {Input<CustomSource>}
	 */
	let input = mediaCache.get(key);
	if (!input) {
		input = new Input({
			source: new CustomSource({
				getSize: async () => {
					const stat = await callFileSystemFunc(fs, 'stat', {
						path,
						json: true
					});
					return stat.size;
				},
				read: async (start, end) => {
					/** @type {Response} */
					const response = await callFileSystemFunc(fs, 'readRaw', {
						path,
						offset: start,
						length: end - start,
						stream: true
					});
					return response.body;
				},
				prefetchProfile: definition.fs_type === 'api' || definition.fs_type === 'db' ? 'network' : "fileSystem",
				maxCacheSize: 4 * 1024 * 1024
			}),
			formats: [MP3, MP4, WAVE, FLAC, OGG, WEBM]
		});

		try {
			const track = await input.getPrimaryAudioTrack();
			if (!track) throw new Error("No audio track found");
			if (!await track.canDecode()) throw new Error("Unsupported audio codec");
		} catch (e) {
			input.dispose();
			throw e;
		}

		const cached = mediaCache.get(key);
		if (!cached) mediaCache.set(key, input);
		else {
			input.dispose();
			input = cached;
		}
	}

	return input.getPrimaryAudioTrack();
};

/**
 * @param {AiChat.FileSystemInstance} fs
 * @param {string} path
 * @param {number} [start]
 * @param {number} [length]
 * @return {Promise<[import("mediabunny").WrappedAudioBuffer[], number]>}
 */
export const sliceAudio = async (fs, path, start = 0, length) => {
	const track = await loadAudio(fs, path);
	const sink = new AudioBufferSink(track);

	/** @type {import("mediabunny").WrappedAudioBuffer[]} */
	const buffers = [];

	const firstTimestamp = await track.getFirstTimestamp();
	const endTimestamp = await track.getDurationFromMetadata();
	const duration = endTimestamp == null ? null : endTimestamp - firstTimestamp;

	start += firstTimestamp;

	if (start < 0) {
		if (duration == null) throwDOMException("Negative seek unavailable because no duration in metadata", FSE_NotSupported);
		start += duration;
		if (start < 0) throwDOMException("Range exceeds total duration "+duration+"s", "InvalidStateError");
	}
	/*if (length < 0 || (duration != null && start + (length||0) > duration)) {
		throwDOMException(`Range [${start}, ${length ? start + length : ''}] exceeds total duration ${duration}s`, "InvalidStateError");
	}*/

	const end = length == null ? undefined : start + length;
	let realEnd = start;

	for await (const chunk of sink.buffers(start, end)) {
		const chunkEnd = chunk.timestamp + chunk.buffer.duration;

		// 这应该不会发生吧
		if (chunkEnd <= start || chunk.timestamp >= end) continue;

		buffers.push(chunk);
		realEnd = Math.max(realEnd, Math.min(end, chunkEnd));
	}

	return [buffers, realEnd - start];
};

/**
 * @param {AiChat.FileSystemInstance} fs
 * @param {string} path
 * @return {Promise<Object>}
 */
export const getMetadata = async (fs, path) => {
	const track = await loadAudio(fs, path);

	const numberOfChannels = await track.getNumberOfChannels();
	const averageBitrate = await track.getAverageBitrate();
	const sampleRate = await track.getSampleRate();
	const totalDuration = await track.getDurationFromMetadata();

	return {
		numChannels: numberOfChannels,
		bitRate: averageBitrate,
		sampleRate,
		durationSec: totalDuration
	};
};