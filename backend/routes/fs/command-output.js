import {isUtf8} from 'node:buffer';
import iconv from '@roj234/uconv';

/**
 * @param {Buffer} buffer
 * @param {string}charset
 */
export const decodeCommandOutput = (buffer, charset = 'auto') => {
	if (charset === 'utf8' || charset === 'utf-8') return buffer.toString('utf8');
	if (charset === 'gbk') return iconv.decode(buffer, 'GBK');
	if (isUtf8(buffer)) return buffer.toString('utf8');

	// UTF-8 和 GBK 的多字节字符都不含 CR/LF，保留原始分隔符。
	let text = '', start = 0;
	for (let i = 0; i <= buffer.length; i++) {
		if (i < buffer.length && buffer[i] !== 10 && buffer[i] !== 13) continue;
		if (i > start) {
			const line = buffer.subarray(start, i);
			text += isUtf8(line) ? line.toString('utf8') : iconv.decode(line, 'GBK');
		}
		if (i < buffer.length) text += String.fromCharCode(buffer[i]);
		start = i + 1;
	}
	return text;
};
