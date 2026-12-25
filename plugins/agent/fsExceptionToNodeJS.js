// Normalize at the public fs boundary, not around arbitrary application code.
const names = new Map([
	['NotFoundError', 'ENOENT'],
	['NotAllowedError', 'EACCES'],
	['SecurityError', 'EACCES'],
	['NoModificationAllowedError', 'EPERM'],
	['QuotaExceededError', 'ENOSPC'],
	['NotReadableError', 'EIO'],
	['NotSupportedError', 'ENOTSUP'],
	['AbortError', 'ABORT_ERR'],
	['TimeoutError', 'ETIMEDOUT'],
	['InvalidCharacterError', 'EINVAL'],
	['SyntaxError', 'EINVAL'],
	['TypeMismatchError', 'EINVAL'],
	['InvalidModificationError', 'EINVAL'],
	['PathExistsError', 'EEXIST']
]);

const descriptions = {
	ENOENT: 'no such file or directory', EACCES: 'permission denied',
	EPERM: 'operation not permitted', ENOSPC: 'no space left on device',
	EIO: 'i/o error', ENOTSUP: 'operation not supported',
	ABORT_ERR: 'the operation was aborted', ETIMEDOUT: 'operation timed out',
	EINVAL: 'invalid argument', EEXIST: 'file already exists',
	EISDIR: 'illegal operation on a directory', ENOTDIR: 'not a directory',
	ENOTEMPTY: 'directory not empty'
};

/** Build a synthetic fs error at a known failure site (e.g. an existing wx target). */
const fsError = (code, syscall, params, cause) => {
	const dest = params.dest;
	const path = params.path ?? params.src;

	const detail = descriptions[code] ?? cause.message;
	let message = `${code}: ${detail}`;
	if (syscall) message += `, ${syscall}`;
	if (path !== undefined) message += ` '${String(path)}'`;
	if (dest !== undefined) message += ` -> '${String(dest)}'`;
	const err = new Error(message, {cause});
	if (code === 'ABORT_ERR') err.name = 'AbortError';
	err.code = code;
	if (syscall) err.syscall = syscall;
	if (path !== undefined) err.path = path;
	if (dest !== undefined) err.dest = dest;
	return err;
};

export const toFsError = (error, method, params) => {
	const kind = error.name;
	let mapped = names.get(kind);
	if (kind === 'TypeMismatchError') {
		//if (context.expected === 'directory') mapped = 'ENOTDIR';
		//if (context.expected === 'file') mapped = 'EISDIR';
	}
	if (kind === 'InvalidModificationError' && method === 'delete') {
		mapped = 'ENOTEMPTY';
	}
	return mapped ? fsError(mapped, method, params, error) : error;
};
