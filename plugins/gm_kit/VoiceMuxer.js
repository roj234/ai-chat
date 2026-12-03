import {UTF8_TEXT_ENCODER} from "@roj234/shared";

const OGG_CRC = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
	let r = i << 24;
	for (let k = 0; k < 8; k++) r = (r & 0x80000000) ? ((r << 1) ^ 0x04c11db7) : (r << 1);
	OGG_CRC[i] = r;
}
function oggCrc(bytes) {
	let crc = 0;
	for (let i = 0; i < bytes.length; i++) {
		crc = ((crc << 8) ^ OGG_CRC[((crc >>> 24) ^ bytes[i]) & 0xff]) >>> 0;
	}
	return crc;
}

// 一个包长 len，拆成 lacing values；长度是 255 整数倍时要补一个 0
function lacing(len) {
	const out = [];
	while (len >= 255) { out.push(255); len -= 255; }
	out.push(len);
	return out;
}

function buildPage(serial, seq, granule, headerType, segments, body) {
	const page = new Uint8Array(27 + segments.length + body.length);
	page[0] = 0x4f; page[1] = 0x67; page[2] = 0x67; page[3] = 0x53; // OggS
	page[4] = 0;                    // version
	page[5] = headerType;
	const g = BigInt(granule);
	for (let i = 0; i < 8; i++) page[6 + i] = Number((g >> BigInt(8 * i)) & 0xffn);
	const dv = new DataView(page.buffer);
	dv.setUint32(14, serial, true);
	dv.setUint32(18, seq, true);
	// 22..25 留 0，先算 CRC
	page[26] = segments.length;
	page.set(segments, 27);
	page.set(body, 27 + segments.length);
	const crc = oggCrc(page);
	dv.setUint32(22, crc, true);
	return page;
}

// ============ OpusHead / OpusTags ============
function opusHead(channels, inputSampleRate, preSkip) {
	const b = new Uint8Array(19);
	b.set(UTF8_TEXT_ENCODER.encode('OpusHead'), 0);
	b[8] = 1;
	b[9] = channels;
	const dv = new DataView(b.buffer);
	dv.setUint16(10, preSkip, true);
	dv.setUint32(12, inputSampleRate, true);
	dv.setInt16(16, 0, true); // output gain
	b[18] = 0; // mapping family
	return b;
}

function opusTags(vendor = 'web') {
	const v = UTF8_TEXT_ENCODER.encode(vendor);
	const b = new Uint8Array(8 + 4 + v.length + 4);
	b.set(UTF8_TEXT_ENCODER.encode('OpusTags'), 0);
	const dv = new DataView(b.buffer);
	dv.setUint32(8, v.length, true);
	b.set(v, 12);
	dv.setUint32(12 + v.length, 0, true);     // 0 条 comment
	return b;
}

const SAMPLE_RATE = 24000;

/**
 * @param {AudioBuffer} ab
 * @return {Promise<Float32Array>}
 */
async function resample(ab) {
	let mono;
	if (ab.numberOfChannels === 1) {
		mono = ab;
	} else {
		mono = new AudioBuffer({ length: ab.length, sampleRate: ab.sampleRate, numberOfChannels: 1 });
		const dst = mono.getChannelData(0);
		for (let c = 0; c < ab.numberOfChannels; c++) {
			const src = ab.getChannelData(c);
			for (let i = 0; i < src.length; i++) dst[i] += src[i];
		}
		for (let i = 0; i < dst.length; i++) dst[i] /= ab.numberOfChannels;
	}
	if (mono.sampleRate === SAMPLE_RATE) return mono.getChannelData(0);

	const len = Math.ceil(mono.duration * SAMPLE_RATE);
	const oc = new OfflineAudioContext(1, len, SAMPLE_RATE);
	const src = oc.createBufferSource();
	src.buffer = mono;
	src.connect(oc.destination);
	src.start();
	const out = await oc.startRendering();
	return out.getChannelData(0);
}

/**
 *
 * @param {AudioBuffer} audioBuffer
 * @param {number} bitrate
 * @return {Promise<Blob>}
 */
export async function encodeOgg(audioBuffer, bitrate = 32000) {
	const pcm = await resample(audioBuffer);

	const serial = (Math.random() * 0xffffffff) >>> 0;
	const PRE_SKIP = 312;
	const chunks = [];
	let seq = 0;

	const head = opusHead(1, 48000, PRE_SKIP);
	chunks.push(buildPage(serial, seq++, 0, 0x02, lacing(head.length), head));

	const tags = opusTags('aint-muxer');
	chunks.push(buildPage(serial, seq++, 0, 0x00, lacing(tags.length), tags));

	let pending = [], pendingBytes = 0, pendingSegs = 0;
	let granule = 0, pendingGranule = 0;

	const flush = (eos) => {
		if (!pending.length) return;
		const segs = [];
		for (const p of pending) segs.push(...lacing(p.length));
		const body = new Uint8Array(pendingBytes);
		let off = 0;
		for (const p of pending) { body.set(p, off); off += p.length; }
		chunks.push(buildPage(serial, seq++, pendingGranule, eos ? 0x04 : 0x00, segs, body));
		pending = []; pendingBytes = 0; pendingSegs = 0;
	};

	const encoder = new AudioEncoder({
		output(chunk) {
			const pkt = new Uint8Array(chunk.byteLength);
			chunk.copyTo(pkt);

			// duration 单位 µs → 48kHz 采样数（WebCodecs Opus 一般是 20ms = 960）
			granule += Math.round((chunk.duration ?? 20000) * 48 / 1000);

			const segCount = lacing(pkt.length).length;

			// 65535
			if (pending.length && (pendingBytes + pkt.length > 4096 || pendingSegs + segCount > 255)) {
				flush(false);
			}

			pending.push(pkt);
			pendingBytes += pkt.length;
			pendingSegs += segCount;
			pendingGranule = granule;
		},
		error: (e) => { throw e; }
	});

	encoder.configure({ codec: 'opus', sampleRate: SAMPLE_RATE, numberOfChannels: 1, bitrate });

	const FRAME = 2400;
	for (let i = 0; i < pcm.length; i += FRAME) {
		const f = pcm.subarray(i, Math.min(i + FRAME, pcm.length));
		const ad = new AudioData({
			format: 'f32-planar',
			sampleRate: SAMPLE_RATE,
			numberOfFrames: f.length,
			numberOfChannels: 1,
			timestamp: Math.round(i * 1e6 / SAMPLE_RATE),
			data: f
		});
		encoder.encode(ad);
		ad.close();
	}

	await encoder.flush();
	encoder.close();
	flush(true);

	return new Blob(chunks, { type: 'audio/ogg' });
}
