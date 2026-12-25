import {throwDOMException} from "./pure-utils.js";

/**
 *
 * @param {Uint8Array} bom
 * @return {[string, number]}
 */
const findBOM = bom => {
	switch (bom[0] & 0xFF) {
		case 0x00:
			if ((bom[1] === 0x00) && (bom[2] === 0xFE) && (bom[3] === 0xFF)) {
				return ["UTF-32BE", 4];
			}
		break;
		case 0xFF:
			if (bom[1] === 0xFE) {
				if ((bom[2] === 0x00) && (bom[3] === 0x00)) {
					return ["UTF-32LE", 4];
				} else {
					return ["UTF-16LE", 2];
				}
			}
		break;
		case 0xEF:
			if ((bom[1] === 0xBB) && (bom[2] === 0xBF)) {
				return ["UTF-8", 3];
			}
		break;
		case 0xFE:
			if ((bom[1] === 0xFF)) {
				return ["UTF-16BE", 2];
			}
		break;
		case 0x84:
			// ZWNBSP in GB18030
			if (bom[1] === 0x31 && (bom[2] === 0x95) && (bom[3] === 0x33)) {
				return ["GB18030", 4];
			}
		break;
	}

	return [];
};

/**
 * 启发式判断是否为二进制数据。
 *
 * @param {Uint8Array} bytes
 * @returns {boolean}
 */
const isBinary = bytes => {
	const length = Math.min(bytes.length, 8192);

	let controls = 0;
	for (let i = 0; i < length; i++) {
		const c = bytes[i];

		if (c === 0) return true;

		if (c < 8 || (c > 13 && c < 32 && c !== 27) || c === 127) {
			controls++;
		}
	}

	return controls >= 4 && controls > length * 0.05;
};

const decoderOptions = { fatal: true, ignoreBOM: true };

/**
 * @param {Blob | Uint8Array} data
 * @param {string} charset
 * @param {number} skip
 * @return {Promise<string>}
 */
const decode = async (data, charset, skip = 0) => {
	if (data instanceof Uint8Array)
		return new TextDecoder(charset, decoderOptions).decode(data.subarray(skip));

	if (skip) data = data.slice(skip);

	const stream = data.stream().pipeThrough(new TextDecoderStream(charset, decoderOptions));

	const reader = stream.getReader();
	let result = '';

	while (true) {
		const {done, value} = await reader.read();
		if (done) return result;
		result += value;
	}
};

/**
 * @param {Blob | Uint8Array} data
 * @return {Promise<string>}
 */
export const readAsString = async data => {
	if (data instanceof Blob && data.size < 1048576)
		data = new Uint8Array(await data.arrayBuffer());

	const head = data instanceof Uint8Array ? data : new Uint8Array(await data.slice(0, 8192).arrayBuffer());

	const [charset, skip] = findBOM(head);

	if (charset) {
		try {
			return await decode(data, charset, skip);
		} catch {}
	}

	if (isBinary(head)) throwDOMException("Cannot read binary file as text", "DataError");

	if (charset !== 'UTF-8') try {
		return await decode(data, 'UTF-8');
	} catch {}

	if (charset !== 'GB18030') try {
		return await decode(data, 'GB18030');
	} catch {}

	throwDOMException("Cannot detect text encoding", "EncodingError");
};