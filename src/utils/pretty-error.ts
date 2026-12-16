// Shorten source locations, not function names or the surrounding stack syntax.
// V8 eval frames may contain several locations on the same line.
function compactFrame(frame: string) {
	if (!/^\s*at\s/.test(frame) && !frame.includes('@')) return frame;
	return frame.replace(/(^\s*at (?:async )?|[(@])((?:[a-z]+:\/\/|[a-z]:[\\/]|\.{0,2}[\\/])[^()\n]*?):(\d+:\d+)(?=\)|$)/gi,
		(_, prefix, path: string, position) => {
			if (path.startsWith('workerbox:///')) return prefix + path.slice('workerbox:///'.length) + ':' + position;
			const file = path.split(/[?#]/, 1)[0].split(/[\\/]/).pop();
			return `${prefix}${file || '<anonymous>'}:${position}`;
		});
}

export function prettyError(error: unknown): string {
	if (typeof error === 'string') return error;
	if (!(error instanceof Error)) {
		try {
			return JSON.stringify(error) ?? String(error);
		} catch {
			return String(error);
		}
	}

	const message = Error.prototype.toString.call(error);
	const stack = error.stack;
	if (typeof stack !== 'string' || !stack || stack === message) return message;
	// Firefox stacks start directly with a frame; V8 usually includes the message.
	const body = stack.startsWith(message + '\n') || stack.startsWith(message + '\r\n')
		? stack.slice(message.length).replace(/^\r?\n/, '') : stack;
	const frames = body.trimEnd().split(/\r?\n/);
	return [message, ...frames.map(compactFrame)].join('\n');
}
