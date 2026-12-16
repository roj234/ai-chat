import {webviewStreamDownloadFile} from "/vendor/jsBridge.js";
import {formatSize} from "unconscious/common/Utils.js";
import {$state} from "unconscious";
import {showToast} from "/src/components/Layer.js";
import {callFileSystemFunc} from "../agent/index.js";
import {downloadFile, prettyError} from "/src/utils/utils.js";
import {ZipWriter} from "@roj234/jszip/io";
import {abortable, createAsyncQueue, formatDuration, sleep} from "/common/pure-utils.js";
import {getDelay, MAX_RETRY} from "./uploader.js";

/** 单文件体积上限，JS堆貌似只有1GB */
const MAX_DOWNLOAD_SIZE = 512 << 20;
/** 超过这个体积就不再压缩，Store 更快也更省内存 */
const MAX_COMPRESS_SIZE = 32 * 1024 ** 2;
/** 小块攒到这个体积再 flush */
const FLUSH_THRESHOLD = 1024 ** 2;
/** 默认打包名 */
const DEFAULT_ARCHIVE_NAME = '下载';

const tooLargeError = (size) => new Error(`体积 ${formatSize(size)} 超过单文件 ${formatSize(MAX_DOWNLOAD_SIZE)} 的下载上限`);

/**
 * @param {(data: Blob, isLast: boolean) => Promise<void>} send
 * @param {(any) => Promise<void>} [abort]
 */
const bufferedWriter = (send, abort) => {
	let tmp = [];
	let tmpSize = 0;
	return new WritableStream({
		write(arr) {
			const size = arr.byteLength ?? arr.size;
			if (tmpSize && tmpSize + size > FLUSH_THRESHOLD) {
				const blob = new Blob(tmp);
				tmp = [arr];
				tmpSize = size;
				return send(blob, false);
			}
			tmp.push(arr);
			tmpSize += size;
		},
		close: () => {
			const blob = new Blob(tmp);
			return send(blob, true);
		},
		abort,
	});
};

/**
 * 挑一种落盘方式
 * @param {string} filename
 * @param {number} [knownSize]
 * @return {FileSystemWritableFileStream | null} null 表示用户关掉了保存对话框
 */
const createDownloadTarget = async (filename, knownSize) => {
	if (IS_ANDROID_BUILD) {
		let id = null;
		const cb = i => id = i;
		return bufferedWriter((blob, isLast) => {
			return webviewStreamDownloadFile(blob, filename, isLast, id).then(cb);
		}, () => {
			//return id && webviewCancelDownloadFile(id);
		});
	}

	if (streamSavingIsSupported) {
		try {
			const handle = await showSaveFilePicker({ suggestedName: filename });
			/**
			 * @type {FileSystemWritableFileStream}
			 */
			const writable = await handle.createWritable();

			return bufferedWriter((blob, isLast) => {
				let p = writable.write(blob);
				if (isLast) p = p.then(() => writable.close());
				return p;
			}, (r) => writable.abort(r));
		} catch (e) {
			if (e?.name === 'AbortError') return;
		}
	}

	if (knownSize > MAX_DOWNLOAD_SIZE) throw tooLargeError(knownSize);
	return null;
};

const streamSavingIsSupported = window.showSaveFilePicker;

/**
 * @typedef {{ name: string, path: string, size: number, mtime?: number }} DownloadJob
 */

/**
 * 下载单个路径
 * @param {AiChat.FileSystemInstance} fs
 * @param {string} path
 * @param {string} name
 * @return {Promise<void>}
 */
export const vfsDownload = (fs, path, name) => vfsDownloadMultiple(fs, [{ path, name }], name);

const speedMeter = (total, onProgress) => {
	const t0 = performance.now();
	let tLast = t0, bLast = 0;
	let smooth = 0;
	const SAMPLE_MS = 250;

	return (received) =>{
		const t = performance.now();
		const dt = t - tLast;
		if (dt >= SAMPLE_MS) {
			// 瞬时速度
			const instant = ((received - bLast) * 1000) / dt;
			// 指数平滑，时间常数 1s，避免数字乱跳
			const alpha = 1 - Math.exp(-dt / 1000);
			smooth = smooth ? smooth + alpha * (instant - smooth) : instant;

			tLast = t;
			bLast = received;

			const avg = (received * 1000) / (t - t0);
			const pct = total ? received / total : null;
			const eta = smooth > 0 && total ? (total - received) / smooth : null;

			onProgress(pct, {
				received,
				total,
				instant,
				speed: smooth,
				average: avg,
				eta,
			});
		}
	}
}

/**
 * 下载多个文件/文件夹：只有一项且是文件时直接下载，其余情况打包为 zip
 * @param {AiChat.FileSystemInstance} fs
 * @param {{ path: string, name?: string, type?: 'file' | 'dir' }[]} items
 * @param {string} [archiveName] 打包文件名（不含 .zip）
 * @return {Promise<void>}
 */
export const vfsDownloadMultiple = async (fs, items, archiveName) => {
	const state = $state("正在读取文件信息");

	const cancel = new AbortController();
	const signal = cancel.signal;

	const close = showToast(state, '', 0, {
		closeBtn: <button className="dct-undo" onClick={() => {
			state.value = '正在取消';
			cancel.abort();
		}}>取消</button>
	});
	/** @type {DownloadJob[]} */
	const jobs = [];
	/** @type {WritableStream | WritableStreamDefaultWriter} */
	let writer;
	let totalSize = 0;
	try {
		for (const item of items) {
			if (signal.aborted) return;

			const info = item.type === 'dir' ? item : await callFileSystemFunc(fs, 'stat', {
				path: item.path,
				json: true
			});

			if (info.type !== 'dir') {
				jobs.push({ name: item.name, path: item.path, size: info.size, mtime: info.mtimeMs });
				totalSize += info.size;
				continue;
			}

			const files = await callFileSystemFunc(fs, 'list', {
				path: item.path, pattern: "**", json: true, limit: 10000,
				showDir: false, showModified: true, showHidden: true
			});
			for (const [relPath, , size, mtime] of files) {
				jobs.push({
					name: item.name + "/" + relPath,
					path: item.path + "/" + relPath,
					size,
					mtime,
				});
				totalSize += size;
			}
		}

		if (jobs.length === 1 && jobs[0].type !== 'dir') {
			const {name, path, size} = jobs[0];

			const target = await createDownloadTarget(name, totalSize);
			if (target === undefined) return;

			if (target === null) {
				let blob;
				for (let attempt = 0; attempt < MAX_RETRY; attempt++) {
					state.value = "正在下载";

					try {
						blob = await callFileSystemFunc(fs, 'readRaw', {path, signal});
						break;
					} catch (e) {
						if (signal.aborted) throw e;

						const delay = getDelay(attempt);
						state.value = "下载出错，"+delay+"ms 后重试\n"+prettyError(e);
						await abortable(sleep(delay), signal);
					}
				}
				blob = new File([blob], name, { type: blob.type });
				downloadFile(blob);
			} else {
				writer = target;
				/** @type {Response} */
				let res = await callFileSystemFunc(fs, 'readRaw', {path, stream: true, signal});
				let received = 0;

				const meter = speedMeter(totalSize, (pct, obj) => {
					state.value = name+` ${(pct * 100).toFixed(2)}% (${formatSize(obj.speed)}/s, ETA ${formatDuration(obj.eta)})`
				});

				let error;
				for (let attempt = 0; attempt < MAX_RETRY; attempt++) {
					state.value = "正在下载";

					const prevProgress = received;
					try {
						await res.body.pipeThrough(new TransformStream({
							transform(chunk, controller) {
								controller.enqueue(chunk);
								meter(received += chunk.byteLength);
							},
						})).pipeTo(target, { signal, preventAbort: true, preventClose: true });
						error = null;
						break;
					} catch (e) {
						if (signal.aborted) throw e;

						// 只要下载到了数据，就重置
						if (received > prevProgress) attempt = 0;

						res = null;
						for (; attempt < MAX_RETRY; attempt++) {
							const delay = getDelay(attempt);

							state.value = "下载出错，"+delay+"ms 后重试\n"+prettyError(e);
							await abortable(sleep(delay), signal);

							try {
								res = await callFileSystemFunc(fs, 'readRaw', {path, stream: true, offset: received, signal});
								break;
							} catch {}
						}

						if (!res?.ok) throw e;
						error = e;
					}
				}

				if (error != null) throw error;
			}
		} else {
			const filename = (archiveName||DEFAULT_ARCHIVE_NAME)+".zip";
			const target = await createDownloadTarget(filename, totalSize);
			if (target === undefined) return;

			const startTime = Date.now();
			let downloadSize = 0;
			let downloadCount = 0;

			writer = target?.getWriter();
			const zw = ZipWriter(writer);

			const [enqueue, flush] = createAsyncQueue(4);

			const meter = speedMeter(totalSize, (pct, obj) => {
				state.value = filename+`: ${(pct * 100).toFixed(2)}% (`+downloadCount+"/"+jobs.length+`, ${formatSize(obj.speed)}/s, ETA ${formatDuration(obj.eta)})`
			});

			/** @type {Promise<void>} */
			let prevWrite;

			for (let i = 0; i < jobs.length; i++) {
				if (signal.aborted) break;

				const it = jobs[i];
				if (it.size > MAX_DOWNLOAD_SIZE) {
					showToast(`文件 ${it.path} (${formatSize(it.size)}) 超过单文件下载上限`, 'error');
					continue;
				}

				await enqueue(async () => {
					// 这里也可以断点续传，但等以后再说
					let blob;
					for (let attempt = 0; attempt < MAX_RETRY; attempt++) {
						try {
							blob = await callFileSystemFunc(fs, 'readRaw', {path: it.path, signal});
							break;
						} catch (e) {
							if (signal.aborted) throw e;

							const delay = getDelay(attempt);
							showToast(`文件 ${it.path} 下载失败，`+delay+"ms 后重试\n"+prettyError(e), 'error', delay);
							await abortable(sleep(delay), signal);
						}
					}
					const doWrite = await zw.add(it.name, new Uint8Array(await blob.arrayBuffer()), {
						compression: blob.size < MAX_COMPRESS_SIZE ? 8 : 0,
						lastModified: it.mtime,
					});

					await prevWrite;
					if (signal.aborted) return;
					prevWrite = doWrite();

					downloadCount++;
					meter(downloadSize += blob.size);
				});
			}
			await flush();
			await prevWrite;

			const blob = await zw.finish();
			if (writer) {
				await writer.write(blob);
			} else {
				blob.name = filename;
				downloadFile(blob);
			}
		}

		if (writer) {
			state.value = '正在保存文件';
			await writer.close();
		}
	} catch (e) {
		await writer?.abort(e).catch(() => {});
		if (!signal.aborted) throw e;
	} finally {
		close();
	}
};
