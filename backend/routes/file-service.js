import fsp from 'node:fs/promises';
import fs, {createWriteStream} from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {readBOM} from "/common/chardet.js";
import iconv from "@roj234/uconv";
import {getToolchainPrompt, updateBash} from "./fs/checkToolchain.js";
import {createTextFileEditHelper, GREP_MAX_COLUMNS, parseReadFooter} from "/common/fs-common.js";
import {ACL} from "/common/ACL.js";
import {pipeline} from "node:stream/promises";
import {formatSize} from "unconscious/common/Utils.js";
import {LRUCache} from "@roj234/lru-cache";
import {compileGlobPattern, emptyAsyncGenerator, generateGlobCode} from "/common/fs-glob.js";
import {Transform, Writable} from 'node:stream';
import {pathFilter} from './fs/paths.js';
// noinspection ES6UnusedImports
import {mpscScheduler, sleep} from "/common/pure-utils.js";
import {getContentType} from "@roj234/ie/utils/mimeTypes.js";
import {safeStat, serveFile} from "@roj234/ie/utils/serveFile.js";
import {HttpError} from "../app.js";
import {ENABLE_THUMBNAIL, FS_COMMAND_TIMEOUT, FS_UPDATE_BASH} from "../config.js";
import {IS_WIN, killProcess, writeStdin} from "./fs/process.js";
import {ANSI_SEQ} from "@roj234/ansi2html/seq";
import {isThumbAvailable, ThumbnailManager} from "./fs/thumbnail.js";
import os from "node:os";

const devNull = () => new Writable({
	write(chunk, encoding, callback) {
		callback();
	},
});

const TEXT_FILE_MAX = 10485760;

async function pathFilterWithIgnore(ctx, relPath, isDir) {
	const targetPath = pathFilter(relPath, ctx);

	const root = ctx.fsRoot;
	const processedRelPath = targetPath.slice(root.length).replaceAll(path.sep, '/');
	const acl = await getACL(root, targetPath);
	if (acl.denyList(processedRelPath, isDir)) throw new HttpError(403, 'This path is readonly');

	return targetPath;
}

/**
 * 尝试用指定编码解码 Blob，失败时抛出异常。
 * 通过检查替换字符 (U+FFFD) 比例来判断二进制/乱码。
 */
function tryDecode(buffer, charset) {
	const text = iconv.decode(buffer, charset);

	let unprintable = 0;
	for (let i = 0; i < Math.min(text.length, 10240); i++) {
		const char = text.charCodeAt(i);
		if (char === 65533 || (char < 32 && char !== 9 && char !== 10 && char !== 13)) {
			unprintable++;
			if (unprintable > 10 && unprintable / (i+1) > 0.05)
				return null;
		}
	}
	return {text,unprintable};
}

function guessCharset(buffer, candidates = ["UTF-8", "GBK"]) {
	let bestResult;
	for (const charset of candidates) {
		const result = tryDecode(buffer, charset);
		if (result) {
			let err = result.unprintable;
			if (!err) return result.text;
			if (!bestResult || err < bestResult.unprintable) bestResult = result;
		}
	}

	if (!bestResult) throw 'Cannot detect charset: binary file';
	return bestResult.text;
}

async function readAsString(buffer) {
	const blob = new Blob([buffer]);
	const [charset, skip] = await readBOM(blob);

	if (charset) return tryDecode(buffer, charset)?.text;
	return guessCharset(buffer);
}

/**
 * 将 Linux 文件模式（整数，如 0o100644）转换为字符串表示，如 "-rw-r--r--"
 * @param {number} mode - 包含文件类型和权限的完整模式 (st_mode)
 * @returns {string} 长度为 10 的权限字符串
 */
function modeToString(mode) {
	// 文件类型掩码及常量
	const S_IFMT   = 0o170000;
	const S_IFSOCK = 0o140000;
	const S_IFLNK  = 0o120000;
	const S_IFREG  = 0o100000;
	const S_IFBLK  = 0o060000;
	const S_IFDIR  = 0o040000;
	const S_IFCHR  = 0o020000;
	const S_IFIFO  = 0o010000;

	// 确定文件类型字符
	const typeMask = mode & S_IFMT;
	let typeChar;
	switch (typeMask) {
		case S_IFREG:  typeChar = '-'; break;
		case S_IFDIR:  typeChar = 'd'; break;
		case S_IFLNK:  typeChar = 'l'; break;
		case S_IFCHR:  typeChar = 'c'; break;
		case S_IFBLK:  typeChar = 'b'; break;
		case S_IFIFO:  typeChar = 'p'; break;
		case S_IFSOCK: typeChar = 's'; break;
		default:       typeChar = '?'; break;
	}

	// 提取各权限组 (0-7)
	const user  = (mode >> 6) & 7;
	const group = (mode >> 3) & 7;
	const other = mode & 7;

	// 特殊权限位
	const setuid = (mode & 0o4000) !== 0;
	const setgid = (mode & 0o2000) !== 0;
	const sticky = (mode & 0o1000) !== 0;

	/**
	 * 将权限位转为 rwx 字符串，处理特殊位显示
	 * @param {number} perm - 权限位 (0-7)
	 * @param {boolean} hasSpecial - 是否设置了特殊位
	 * @param {string} specialChar - 特殊位字符 ('s' 或 't')
	 * @returns {string} 长度为 3 的权限字符串
	 */
	function permChars(perm, hasSpecial, specialChar) {
		const r = (perm & 4) ? 'r' : '-';
		const w = (perm & 2) ? 'w' : '-';
		let x;
		if (hasSpecial) {
			// 有执行权限 -> 小写，否则 -> 大写
			x = (perm & 1) ? specialChar : specialChar.toUpperCase();
		} else {
			x = (perm & 1) ? 'x' : '-';
		}
		return r + w + x;
	}

	const userStr  = permChars(user, setuid, 's');
	const groupStr = permChars(group, setgid, 's');
	const otherStr = permChars(other, sticky, 't');

	return typeChar + userStr + groupStr + otherStr;
}

// ---------- 路由注册 ----------

const matcherCache = new LRUCache(255);
/**
 *
 * @param {string} root
 * @param {string} targetDir
 * @returns {Promise<ACL>}
 */
const getACL = async (root, targetDir) => {
	let matcher = matcherCache.get(root);
	if (!matcher) {
		matcher = new ACL();

		/*let current = targetDir;
		do {
			current = path.dirname(current);
		} while (current.startsWith(root + path.sep) || current === root);*/

		for (const name of ['.ignore', '.gitignore']) {
			try {
				matcher.parseIgnore(await fsp.readFile(path.join(root, name), 'utf-8'));
				break;
			} catch {}
		}
		matcher.compile();
		matcherCache.set(root, matcher);
	}

	return matcher;
};

async function glob(pattern, path_, showHidden, acl, exclude) {
	const result = compileGlobPattern(pattern, path_, exclude);
	const handle = result.path;

	try {
		await fsp.access(handle);
	} catch {
		return emptyAsyncGenerator();
	}

	return eval(generateGlobCode(true));
}

/**
 * @param {AiChatBackend.Router} router
 * @param {boolean} allowExec
 * @param {string} dataPath
 */
export async function registerFsRoutes(router, allowExec, dataPath) {
	// 辅助：发送非 JSON 响应（如图片、文本）
	const sendRaw = (res, status, contentType, data) => {
		res.writeHead(status, { 'Content-Type': contentType });
		res.end(data);
	};
	const sendText = (res, text) => sendRaw(res, 200, 'text/plain;charset=utf-8', text);

	const listFileHandler = async ({
		path: filePath = '.',
		pattern,
		json = false,
		limit = 500,
		modifiedSince = 0,
		showDir = null,
		showModified = false,
		exclude = [],
		showHidden,
	}, ctx) => {
		pattern = pattern || '*';
		// 行为一致，顺便给AI擦屁股
		if (pattern.startsWith("*.") && !pattern.includes('/')) pattern = "**/"+pattern;

		const safePath = pathFilter(filePath, ctx);
		const acl = await getACL(ctx.fsRoot, safePath);

		let stat;
		try {
			stat = await fsp.stat(safePath);
		} catch (e) {
			if (e.code === 'ENOENT' && filePath.length <= 1) await fsp.mkdir(safePath, { recursive: true });
			else throw e;
		}
		if (stat && !stat.isDirectory()) throw new Error("Cannot use glob on file");

		let prefix = '';
		let modSince = modifiedSince ? +new Date(modifiedSince) : 0;
		if (!isFinite(modSince)) throw 'Invalid date';

		if (null == showHidden) showHidden = /(?:^|\/)\.[^./]/.test(pattern);

		const result = [];
		for await (const entry of await glob(pattern, safePath, showHidden, acl, exclude)) {
			const parentPath = entry.parentPath.slice(safePath.length+1).replaceAll(path.sep, '/');
			const displayPath = pattern !== '*' && parentPath ? parentPath+'/'+entry.name : entry.name;

			if (result.length >= limit) {
				prefix = `[TRUNCATED to ${limit} entries, use a more specific path or pattern]\n`;
				break;
			}

			const fullPath = path.join(entry.parentPath, entry.name);
			const stats = await fsp.stat(fullPath);

			if (!stats.isDirectory()) {
				if (showDir !== 'only' && stats.mtimeMs >= modSince) {
					const item = [displayPath, "file", json ? stats.size : formatSize(stats.size)];
					if (showModified || modSince) item.push(json ? Math.round(stats.mtimeMs) : stats.mtime.toISOString().slice(0, -5));
					result.push(item);
				}
			} else if (displayPath && (showDir != null ? showDir : !modSince)) {
				const ignore = acl.denyList(displayPath, true);
				const arr = [displayPath, ignore === 'skip' ? "dir (descents skipped)" : "dir"];
				if (showModified) arr.push(0, json ? Math.round(stats.mtimeMs) : stats.mtime.toISOString().slice(0, -5));
				result.push(arr);
			}
		}

		if (modSince) result.sort((a, b) => b[3] - a[3]);

		if (json) return result;
		return result.length ? prefix+result.map(item => item.join("\t")).join("\n") : "[No result]";
	}

	const teh = createTextFileEditHelper({
		list: listFileHandler,
		absPath: pathFilter,
		async read(path, ctx) {
			const stats = await fsp.stat(path);
			if (stats.size > TEXT_FILE_MAX) {
				const msg = `File too large (${stats.size} > ${TEXT_FILE_MAX})`;
				if (!ctx?.send) throw msg; // for grep
				return ctx.send(400, { error: msg });
			}
			return readAsString(await fsp.readFile(path));
		},
		async write(path1, data, ctx) {
			const safePath = await pathFilterWithIgnore(ctx, path1);
			await fsp.mkdir(path.dirname(safePath), { recursive: true });
			await fsp.writeFile(safePath, data, 'utf-8');
			if (/\.(gitignore|ignore)$/.test(safePath)) matcherCache.delete(ctx.fsRoot);
		},
		async mtime(path) {
			return (await fsp.stat(path)).mtimeMs;
		}
	});

	router.post('/read', async (ctx) => {
		sendText(ctx.res, await teh.read(await ctx.readAsObject(), ctx));
	});
	router.post('/patch', async (ctx) => {
		sendText(ctx.res, await teh.patch(await ctx.readAsObject(), ctx));
	});
	router.post('/edit', async (ctx) => {
		sendText(ctx.res, await teh.edit(await ctx.readAsObject(), ctx));
	});
	router.post('/atomicEdit', async (ctx) => {
		sendText(ctx.res, await teh.atomicEdit(await ctx.readAsObject(TEXT_FILE_MAX), ctx));
	});
	router.post('/write', async (ctx) => {
		sendText(ctx.res, await teh.write(await ctx.readAsObject(TEXT_FILE_MAX), ctx));
	});
	router.post('/append', async (ctx) => {
		const { path, content, newline = true } = await ctx.readAsObject();
		const safePath = await pathFilterWithIgnore(ctx, path);

		let needNewline;
		if (newline) {
			try {
				const size = (await safeStat(safePath)).size;
				if (size) {
					const fd = await fsp.open(safePath, 'r');
					try {
						const buf = Buffer.allocUnsafe(1);
						const {bytesRead} = await fd.read(buf, 0, 1, size - 1);
						needNewline = bytesRead === 1 && buf[0] !== 0x0a;
					} finally {
						await fd.close();
					}
				}
			} catch {}
		}

		await fsp.appendFile(safePath, needNewline ? '\n'+content : content, 'utf8');
		if (/\.(gitignore|ignore)$/.test(path)) matcherCache.delete(ctx.fsRoot);
		sendText(ctx.res, "success");
	});

	// ── Binary read/write/append (bypass text line cache) ──

	router.get('/readRaw', async (ctx) => {
		const filePath = ctx.searchParams.get('path');
		const safePath = pathFilter(filePath, ctx);

		const stats = await safeStat(safePath);
		const isJson = ctx.req.headers.accept?.includes("application/json");

		if (!stats.isFile()) {
			// readRaw 可能被浏览器直接访问
			if (isJson) {
				const code = stats.isDirectory() ? "EISDIR" : "ENOENT";
				throw Object.assign(new HttpError(stats.isDirectory() ? 403 : 404, code+": "+filePath), { code, syscall: 'stat' });
			}
			throw new HttpError(404,  `无法读取 ${filePath} (不存在或被占用)`);
		}

		// 刻意不限制大小。
		await serveFile(ctx, {
			size: stats.size,
			lastModified: stats.mtimeMs,
			type: getContentType(safePath),
			volatile: true
		}, safePath);
	});

	const IMAGE_EXT = /\.?(?:jpg|jpeg|jpe|jfif|png|apng|gif|webp|bmp|svg|ico|avif|heic|heif)$/i;

	if (ENABLE_THUMBNAIL && await isThumbAvailable()) {
		const threads = typeof ENABLE_THUMBNAIL === 'number' ? ENABLE_THUMBNAIL : Math.max(1, os.availableParallelism() - 1);

		await fsp.mkdir(dataPath+'/thumbs', { recursive: true });

		const map = {
			/*64: new ThumbnailManager({
				dbPath: dataPath+"/thumbs/64.db",
				threads,
				size: 64
			}),*/
			256: new ThumbnailManager({
				dbPath: dataPath+"/thumbs/256.db",
				threads,
				size: 256
			})
		};
		//map[64].inflight = map[256].inflight;
		globalThis.AiChatAPI.addShutdownHook(() => {
			Object.values(map).forEach(e => e.close());
		})

		console.log("[Thumbnail] init max_threads=", threads);

		router.get('/thumb', async (ctx) => {
			const filePath = ctx.searchParams.get('path');
			if (!filePath) return ctx.send(204);

			const size = parseInt(ctx.searchParams.get('size'), 10) || 256;
			const safePath = await pathFilterWithIgnore(ctx, filePath);
			if (!IMAGE_EXT.test(safePath)) return ctx.send(400, { error: 'extension may not image' });

			if (!map[size]) return ctx.send(400);

			const image = await map[size].getThumbnail(safePath);

			const res = ctx.res;
			res.writeHead(200, {
				'Content-Type': 'image/webp',
				'Content-Length': image.length,
				'Cache-Control': 'public, max-age=31536000, immutable'
			});
			res.write(image);
			res.end();
		});
	}

	/**
	 * @param {AiChatBackend.RouteContext} ctx
	 */
	const binaryWriteHandler = async (ctx) => {
		const filePath = ctx.searchParams.get('path');
		const safePath = await pathFilterWithIgnore(ctx, filePath);
		await fsp.mkdir(path.dirname(safePath), { recursive: true });

		let isAppend = ctx.url.pathname.endsWith("/appendRaw");
		let start, length, totalSize;

		const range = ctx.req.headers['content-range'];
		if (range) {
			const match = range.match(/^bytes (\d+)-(\d+)\/(?:\*|(\d+))$/);
			if (!match) throw new HttpError(400, 'unsupported content-range');

			start = parseInt(match[1], 10);
			const end = match[2] ? parseInt(match[2], 10) : Infinity;
			totalSize = match[3] ? parseInt(match[3], 10) : null;
			if (end < start || (totalSize != null && end >= totalSize)) throw new HttpError(416, 'invalid range');
			isAppend = true;
			if (end !== Infinity) {
				length = end - start + 1;

				const contentLength = ctx.req.headers['content-length'];
				if (contentLength && length !== parseInt(contentLength, 10))
					throw new HttpError(416, 'invalid content-length != '+length);
			}
		}

		if (ctx.req.headers['if-none-match'] === '*') {
			if (!(await safeStat(safePath)).notExist) {
				throw new HttpError(412, "FILE_ALREADY_EXIST");
			}
		}

		// 带offset不加锁并发上传。
		//const unlock = start != null ? () => {} : await fileLock(ctx, safePath);
		try {
			const fd = await fsp.open(safePath, fs.constants.O_CREAT | fs.constants.O_WRONLY);

			try {
				const stat = await fd.stat();

				const ifUnmodifiedSince = ctx.req.headers['if-unmodified-since'];
				const imsDate = new Date(ifUnmodifiedSince);
				if (!isNaN(imsDate.getTime()) && stat.mtimeMs > imsDate.getTime()) throw new HttpError(412, '', { 'Last-Modified': stat.mtime.toUTCString() });

				if (!isAppend) await fd.truncate(0);
				if (totalSize != null && stat.size !== totalSize) {
					if (stat.size > 0) throw new HttpError(416, '', { Range: `bytes=0-${stat.size-1}` });
					await fd.truncate(totalSize).catch(() => {});
				}

				const isOverwrite = start + length === totalSize || !isAppend;

				const out = fd.createWriteStream(isAppend ? {
					start: start ?? stat.size,
				} : undefined);

				const opt = { end: false };

				// 不回滚，没有临时文件：能上传说明客户端知道文件内容。
				try {
					await (length > 0 ? pipeline(ctx.req, new Transform({
						transform(chunk, _e, cb) {
							length -= chunk.length;
							if (length < 0) return cb(new HttpError(400, 'body exceeds content-range'));
							cb(null, chunk);
						},
					}), out, opt) : pipeline(ctx.req, out, opt));
				} catch (e) {
					if (isAppend && start == null) {
						// 除了单纯追加（不指定offset的）场景。
						await fsp.truncate(safePath, stat.size).catch(() => {});
					}
					throw e;
				}

				if (length) throw new HttpError(400, `short body: want ${length} more bytes`);

				const mtime = parseInt(ctx.req.headers['x-mtime'], 10) / 1000 || 0;
				if (isOverwrite && mtime > 0) await fd.utimes(mtime, mtime);
			} finally {
				await fd.close();
			}
		} finally {
			//unlock();
		}

		if (/\.(gitignore|ignore)$/.test(filePath)) matcherCache.delete(ctx.fsRoot);
		teh.del(safePath);

		ctx.send(201);
	};

	router.post('/writeRaw', binaryWriteHandler);
	router.post('/appendRaw', binaryWriteHandler);

	// 文件/目录信息
	router.post('/stat', async (ctx) => {
		const { path: filePath, json } = await ctx.readAsObject();
		const stats = await fsp.stat(pathFilter(filePath, ctx));
		const type = stats.isDirectory() ? "dir" : "file";
		ctx.send(200, json ? {...stats, type} : `type: ${type}
mode: ${modeToString(stats.mode)}
size: ${stats.size}
atime: ${new Date(stats.atimeMs).toISOString()}
mtime: ${new Date(stats.mtimeMs).toISOString()}
ctime: ${new Date(stats.ctimeMs).toISOString()}
nlink: ${stats.nlink}`);
	});
	router.post('/list', async (ctx) => {
		const obj = await listFileHandler(await ctx.readAsObject(), ctx);
		if (typeof obj === 'string') sendText(ctx.res, obj);
		else ctx.send(200, obj);
	});

	// 基础操作
	router.post('/mkdir', async (ctx) => {
		const { path: filePath, recursive = true } = await ctx.readAsObject();
		await fsp.mkdir(await pathFilterWithIgnore(ctx, filePath, true), { recursive });
		ctx.send(204);
	});
	router.post('/copy', async (ctx) => {
		const { src, dest, move, overwrite = true } = await ctx.readAsObject();
		const safeSrc = await (move ? pathFilterWithIgnore(ctx, src, true) : pathFilter(src, ctx));
		const safeDest = await pathFilterWithIgnore(ctx, dest, true);

		const srcStat = await fsp.stat(safeSrc);
		const destStat = await safeStat(safeDest);

		if (!destStat.notExist) {
			if (!overwrite) throw 'Destination already exists';
			if (srcStat.isDirectory() !== destStat.isDirectory())
				throw 'Source kind !== destination kind (file/folder)';
		}

		if (move) {
			await fsp.mkdir(path.dirname(safeDest), { recursive: true });
			await fsp.rename(safeSrc, safeDest);
		} else {
			await fsp.cp(safeSrc, safeDest, { recursive: true, preserveTimestamps: true });
		}
		ctx.send(201);
	});
	router.post('/delete', async (ctx) => {
		const { path: filePath, recursive = true, force = false } = await ctx.readAsObject();
		const safePath = await pathFilterWithIgnore(ctx, filePath, true);
		if (safePath.length < ctx.fsRoot.length) return ctx.send(403, { error: 'Cannot delete root' });

		await fsp.rm(safePath, { recursive, force }).catch(e => {
			if (e.code === 'ERR_FS_EISDIR' && !recursive)
				return fsp.rmdir(safePath);
			throw e;
		});
		teh.del(safePath);
		ctx.send(204);
	});

	const OUTPUT_LIMIT = 20000;
	const HALF = Math.floor(OUTPUT_LIMIT / 2);

	/** @type {Map<number, {child: import('node:child_process').ChildProcess, logFile: string, cwd: string, timer: ReturnType<typeof setTimeout>, message?: string, killing?: boolean}>} */
	const processes = new Map();

	globalThis.AiChatAPI.addShutdownHook(() => Promise.all([...processes.values()].map(info => killProcess(info.child, 0))));

	// 事件总线
	let events = [];
	let waiters = new Set;
	let eventId = 0;

	const EVENT_QUEUE_CAP = 1000;
	const EVENT_TTL = 3600_000;
	const RUN_ID = Math.random().toString(36).slice(3);

	/**
	 * 发布事件。无论有没有等待者都入队，客户端断线/F5 期间的事件由积压队列补发。
	 */
	const postEvent = (type, data) => {
		const now = Date.now();
		events.push({id: eventId++, type, time: now, ...data});

		while (events.length > EVENT_QUEUE_CAP || (events.length && now - events[0].time > EVENT_TTL))
			events.shift();

		if (waiters.size) {
			waiters.forEach(waiter => waiter());
			waiters.clear();
		}
	};

	router.post('/event', async (ctx) => {
		const {runId, since = 0} = await ctx.readAsObject();
		const deadline = Date.now() + 120000;

		const collect = () => {
			const pos = events.findIndex(e => e.id >= since);
			return {
				runId: RUN_ID,
				events: pos < 0 ? [] : events.slice(pos),
				next: eventId,
			};
		};

		let id = events.at(-1)?.id;
		if ((id == null || id < since) && (runId === RUN_ID)) {
			if (waiters.size > 64) return ctx.send(503, { error: 'too many concurrent waits' });

			await new Promise(resolve => {
				const timer = setTimeout(done, deadline - Date.now());
				function done() {
					clearTimeout(timer);
					waiters.delete(done);
					resolve();
				}
				waiters.add(done);
			});
		}

		ctx.send(200, collect());
	});

	/**
	 * 统一执行命令并限制输出大小，按到达顺序交错拼接 stdout/stderr
	 * @param {string} command     - 要执行的程序或 shell 命令
	 * @param {string[]} args      - 程序参数（shell 模式时传空数组）
	 * @param {object}   options   - { cwd, timeout(ms), shell(boolean|string), }
	 * @returns {AiChat.Cancellable<{code: number, text: string}>}
	 */
	function executeCommand(command, args, { cwd, timeout, shell = false, dir = '.', inline, background, env, kill, stdin = true }) {
		const child = spawn(command, args, {
			cwd,
			stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
			shell,
			// POSIX 下让子进程成为进程组组长，killProcess 才能用 -pid 杀掉整棵树
			detached: !IS_WIN,
			env: {
				...process.env,
				...env
			}
		});

		// Pipe failures also emit 'error' after the write/end callback reports them.
		child.stdin?.on('error', () => {});
		let head = Buffer.alloc(0), tail = Buffer.alloc(0);
		let totalBytes = 0;

		let logName = `/pid-${child.pid}-${Math.random().toString(36).slice(3, 7)}.log`;
		let file = null;
		const logAbsolutePath = path.join(cwd, logName);

		const createLogStream = () => {
			file = createWriteStream(logAbsolutePath, { flags: 'w' });
			file.on('error', (err) => {
				child.stdout.unpipe(file);
				child.stderr.unpipe(file);
				console.error("[进程] 日志写入失败", err);
				file = devNull();
			});
		};

		/** @param {Buffer} chunk */
		const onData = (chunk) => {
			totalBytes += chunk.length;

			if (file) {
				if (file.writableEnded) return;

				file.write(chunk);
				tail = Buffer.concat([tail, chunk]).subarray(-HALF);
			} else {
				tail = Buffer.concat([tail, chunk]);
				if (!inline && tail.length > OUTPUT_LIMIT) {
					createLogStream();
					file.write(tail);

					head = tail.subarray(0, HALF);
					tail = tail.subarray(-HALF);
				}
			}
		};

		child.stdout.on('data', onData);
		child.stderr.on('data', onData);

		const decode = (buf) => {
			try {
				return guessCharset(buf);
			} catch {
				return buf.toString();
			}
		};
		const getLog = () => {
			if (!file) return decode(tail);

			return `[WARNING: Large output omitted (${formatSize(totalBytes)}), log saved to: ${JSON.stringify(dir + logName)}]\n`
				+ decode(head)
				+ `\n[WARNING: Omitted ${totalBytes - OUTPUT_LIMIT} bytes]\n`
				+ decode(tail);
		};

		const startTime = Date.now();
		let notify = false;

		let reject, resolve;
		const result = new Promise((res, rej) => {
			resolve = res;
			reject = rej;
		});

		let timer = setTimeout(() => {
			child.stdout.off('data', onData);
			child.stderr.off('data', onData);

			if (kill) {
				killProcess(child);
				resolve({
					code: 'TIMEOUT, killed (pid='+child.pid+', logPath='+JSON.stringify(dir + logName)+')',
					text: getLog(),
				});
				return;
			}

			resolve({
				code: (background?'':'TIMEOUT, ')+'Running in background (pid='+child.pid+', logPath='+JSON.stringify(dir + logName)+')',
				text: getLog(),
			});

			if (!file) createLogStream();

			file.write(tail);
			head = tail = null;
			notify = true;

			child.stdout.pipe(file, { end: false });
			child.stderr.pipe(file, { end: false });
		}, Math.min(background ? 100 : timeout, 275000));

		if (!inline && child.pid != null)
			processes.set(child.pid, { child, logFile: dir+logName, cwd, timer });

		console.log("[进程] 已启动", child.pid, command, args);

		child.on('error', (err) => {
			clearTimeout(timer);
			if (!inline) processes.delete(child.pid);
			resolve({ code: -1, text: err.message });
		});

		child.on('exit', (code, signal) => {
			const info = !inline ? processes.get(child.pid) : null;
			if (!inline) processes.delete(child.pid);

			file?.end();
			clearTimeout(timer);

			const codeStr = signal || "0x"+code.toString(16);
			console.log("[进程] 已停止", child.pid, codeStr);

			if (notify) {
				safeStat(logAbsolutePath).then(async stat => {
					let logFile = dir+logName; // 这个给AI看
					let log = '', logLines = 0;
					if (stat.size) {
						log = await teh.read({ path: logAbsolutePath, offset: -50, maxChars: 4096 }, { fsRoot: '' })
							.catch((e) => "InternalError: "+(e.message ?? e));

						const footer = parseReadFooter(log);
						// Keep the log file if the preview is incomplete or failed.
						logLines = footer && !footer.warning ? footer.total : Infinity;
					}

					if (logLines <= 50 && log.length < 4000)
						await fsp.rm(logAbsolutePath).then(() => logFile = '', () => {});

					postEvent('process-exit', {
						pid: child.pid,
						code: codeStr,
						logFile,
						log,
						duration: Date.now() - startTime,
						message: !info ? true : info?.message
					});
				});
				processes.delete(child.pid);
			}

			if (head == null) return;

			resolve({
				code: codeStr,
				text: getLog()
			});
		});

		return {
			cancel() {
				clearTimeout(timer);
				reject("取消");
				killProcess(child);
			},
			done: result.then(r => ({ code: r.code ?? 0, text: r.text.replaceAll(ANSI_SEQ, ""), duration: Date.now() - startTime }))
		}
	}

	/**
	 * 终止后台程序
	 */
	router.post('/kill', async (ctx) => {
		const { pid, message } = await ctx.readAsObject();
		const info = processes.get(pid);

		if (!info) return sendText(ctx.res, `Error: process died or not started by agent.`);

		const { child, logFile, timer } = info;

		if (child.exitCode !== null || child.signalCode != null) {
			processes.delete(pid);
			return sendText(ctx.res,
				`status: exited earlier
exitCode: ${child.exitCode}
logPath: ${logFile}`
			);
		}

		clearTimeout(timer);
		if (!message) {
			processes.delete(pid);
			info.message = true;
		} else {
			info.message = message;
		}
		await killProcess(child);

		sendText(ctx.res,
			`status: killed
logPath: ${logFile}`
		);
	});

	let bashPath = 'bash';
	let rgPath = path.join(import.meta.dirname, 'bin', 'rg.exe');
	try {
		await fsp.access(rgPath);
	} catch {
		rgPath = 'rg';
	}
	let rgUsable = true;

	router.post('/grep', async (ctx) => {
		const body = await ctx.readAsObject();
		let { glob = "**", } = body;
		if (glob.startsWith("*.") && !glob.includes('/')) glob = "**/"+glob;

		rgNotUsable:
		if (rgUsable && glob.includes("**")) {
			const {
				pattern,
				path = ".",
				context = 0,
				maxFiles = 50,
				maxMatchesPerFile = 10,
			} = body;

			const cwd = pathFilter(path, ctx);
			if (!(await safeStat(cwd)).isDirectory()) break rgNotUsable;

			const args = [
				//"-i", // --ignore-case
				"-n", // --line-number
				"--no-require-git",
				"--no-messages",
				"--heading",
				"-M", GREP_MAX_COLUMNS,
				"--max-columns-preview",
				"--color", "never",
				"--field-match-separator", "\x1f",
				//"--field-context-separator", "-",
				//"--context-separator", "--",

				// 这是一个trick，传入glob的同时让rg遵守.ignore规则
				"--glob-case-insensitive",
				"--type-add",
				"foo:"+glob,
				"-tfoo",

				"-m", maxMatchesPerFile,
				"-C", context,
				"--path-separator", "/",
				"--engine", "auto",
				"--",
				pattern
			];

			let { code, text } = await executeCommand(rgPath, args, {
				cwd,
				inline: true,
				stdin: false,
				timeout: 15000,
				kill: true,
				charset: 'utf8'
			}).done;

			// ENOENT
			if (code === -1) {
				rgUsable = false;
				break rgNotUsable;
			}

			const arr = text.split("\n\n");
			return sendText(ctx.res, (arr.length === 1 ? arr[0] : arr.length < maxFiles ? text : arr.slice(0, maxFiles).join("\n\n")) || '[No match]');
		}

		sendText(ctx.res, await teh.grep(body, ctx));
	});

	if (allowExec) {
		let defaultShell = 'bash';
		const getEnv = async () => {
			const prompt = await getToolchainPrompt();
			defaultShell = prompt.startsWith("os: Windows") ? prompt.includes("bash: No") ? 'powershell' : "bashemu" : 'bash';
			return prompt;
		};

		getEnv().then((prompt) => {
			if (!defaultShell.startsWith("bash") && FS_UPDATE_BASH) updateBash();
			console.log(prompt);
			console.log("\n命令宿主: "+defaultShell);
		});

		router.get('/env', async (ctx) => {
			return ctx.send(200, { programs: ctx.fsNoShell ? undefined : await getEnv(), location: ctx.fsRoot })
		});

		router.post('/feed', async (ctx) => {
			const { pid, content, eof } = await ctx.readAsObject();
			const info = processes.get(pid);

			if (!info) return sendText(ctx.res, `Error: process died or not started by agent.`);

			const { child, logFile } = info;
			// 在写入前监听，避免漏掉进程的即时回复。
			const chunks = [];
			let bytes = 0;
			const collect = chunk => {
				if (bytes < OUTPUT_LIMIT) chunks.push(chunk.subarray(0, OUTPUT_LIMIT - bytes));
				bytes += chunk.length;
			};

			child.stdout.on('data', collect);
			child.stderr.on('data', collect);
			try {
				await Promise.all([
					writeStdin(child.stdin, content, eof),
					sleep(250)
				]);
			} catch (err) {
				return sendText(ctx.res, `Error: ${err.message}`);
			} finally {
				child.stdout.off('data', collect);
				child.stderr.off('data', collect);
			}

			const status = eof ? 'Stdin closed' : 'Successfully written';
			if (!bytes) return sendText(ctx.res, `${status}, read ${logFile} for new output.`);

			const buffer = Buffer.concat(chunks);
			let output;
			try {
				output = guessCharset(buffer);
			} catch {
				output = buffer.toString();
			}
			if (bytes > OUTPUT_LIMIT) output += `\n[Output truncated, read ${logFile} for full output.]`;
			sendText(ctx.res, `${status}\n${output}`);
		});

		router.post('/spawn', async (ctx) => {
			if (ctx.fsNoShell) return ctx.send(403);

			const {
				program, arguments: args, cwd = '',
				timeout = FS_COMMAND_TIMEOUT, background = false,
				charset = 'utf8',
				env
			} = await ctx.readAsObject();

			const cwd1 = await pathFilterWithIgnore(ctx, cwd, true);
			if (ctx.res.closed) return;

			let reallyDone = false;
			const {cancel, done} = executeCommand(program, args, {
				cwd: cwd1,
				timeout: timeout * 1000,
				background,
				charset,
				env
			});

			ctx.res.once('close', () => {
				if (!reallyDone) cancel();
			});

			const { code, text, duration } = await done;
			reallyDone = true;

			sendText(ctx.res, `${typeof code === 'number'?'Exit code '+code:code} (wall time ${(duration/1000).toFixed(1)}s)\n${text}`);
		});

		router.post('/shell', async (ctx) => {
			if (ctx.fsNoShell) return ctx.send(403);

			let {
				command, cwd = '', shell = defaultShell,
				timeout = FS_COMMAND_TIMEOUT, background = false,
				charset = 'utf8',
				env
			} = await ctx.readAsObject();
			let args = [];

			if (command.startsWith('sleep ')) throw 'NotAllowedError: sleep is not allowed, use Wait';

			if (process.env.AINT_EXPERIMENTAL_BASH_GUARD)
				command = `set -Eeuo pipefail\nIFS=$'\\n\\t'\n`+command;

			if (shell === 'bashemu') {
				shell = false;
				args = ['-c', command];
				command = bashPath;
			}

			const cwd1 = await pathFilterWithIgnore(ctx, cwd, true);
			if (ctx.res.closed) return;

			let reallyDone = false;
			const {cancel, done} = executeCommand(command, args, {
				cwd: cwd1,
				timeout: timeout * 1000,
				background,
				shell,
				charset,
				env
			});

			ctx.res.once('close', () => {
				if (!reallyDone) cancel();
			});

			let { code, text, duration } = await done;
			reallyDone = true;

			if (globalThis.AiChatAPI.hideUser) text = text.replaceAll(new RegExp("\\b"+process.env.USERNAME+"\\b", "g"), "user");
			sendText(ctx.res, `${typeof code === 'number'?'Exit code '+code:code} (wall time ${(duration/1000).toFixed(1)}s)\n${text}`);
		});
	}
}