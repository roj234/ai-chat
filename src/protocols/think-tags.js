const tags = ['<think>', '<thinking>', '<thought>', '<reasoning>'];
const maxTagLength = Math.max(...tags.map(t => t.length));

/**
 * 每次生成创建一个实例。只在正文开头探测一次；工具、图片或流结束前调用 flush。
 * 确认开标签时立即发送空的思考增量，空思考和中断也要保留 think。
 * @param {{text: (delta: string) => void, reasoning: (delta: string, format: string) => void, resumeTag?: string}} options
 */
export function createThinkTagParser({text, reasoning, resumeTag}) {
	let probing = !resumeTag;
	let tag = resumeTag;
	let close = tag ? `</${tag}>` : '';
	let buffer = '';
	let skipNewline = false;

	const push = delta => {
		if (!delta) return;
		if (!probing && !close && !skipNewline) return text(delta);
		buffer += delta;

		if (probing) {
			const trimmed = buffer.trimStart();
			const prefix = trimmed.slice(0, maxTagLength).toLowerCase();
			const open = tags.find(t => prefix.startsWith(t));
			if (!open) {
				if (tags.some(t => t.startsWith(prefix))) return;
				return flush();
			}

			probing = false;
			tag = trimmed.slice(1, open.length - 1);
			close = `</${tag}>`;
			buffer = trimmed.slice(open.length);
			reasoning('', 'm' + tag);
		}

		if (close) {
			const pos = buffer.indexOf(close);
			if (pos < 0) {
				// 仅保留可能属于跨块闭标签的尾部。
				const start = buffer.lastIndexOf('<');
				const end = start >= 0 && close.startsWith(buffer.slice(start)) ? start : buffer.length;
				if (end) reasoning(buffer.slice(0, end), 'm' + tag);
				buffer = buffer.slice(end);
				return;
			}
			if (pos) reasoning(buffer.slice(0, pos), 'm' + tag);
			buffer = buffer.slice(pos + close.length);
			close = '';
			skipNewline = true;
		}

		// 保持旧协议的单个分隔换行可选，不能吞掉正文缩进。
		if (!buffer || buffer === '\r') return;
		buffer = buffer.replace(/^\r?\n/, '');
		flush();
	};

	const flush = () => {
		probing = skipNewline = false;
		if (buffer) {
			if (close) reasoning(buffer, 'm' + tag);
			else text(buffer);
			buffer = '';
		}
	};

	return {push, flush};
}
