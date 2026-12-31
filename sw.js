/**
 * Service Worker: Blob LRU 缓存
 */
import {getContentType} from "@roj234/ie/utils/mimeTypes.js";
import {
	SW_ClearVFSCache,
	SW_GetCacheUsage,
	SW_GetVFSData,
	SW_GetVFSInstance,
	SW_Response,
	SW_SetCacheCapacity,
	SW_Uninstall
} from "./common/sw-protocol.js";

const CACHE_NAME = 'blob-cache-v2';
const CACHE_NAME_ASSETS = 'assets-cache-v1';
const BLOB_URL_PATTERN = /\/api\/v2.*\/blob\/([a-zA-Z0-9_-]{43})\/?$/;
const ASSETS_URL_PATTERN = /\/assets\/[a-zA-Z0-9\-_.\/]+\.(?:js|mjs|css|png|woff2)$/;

// ===== 生命周期 =====
self.addEventListener('install', (event) => {
	self.skipWaiting();
});

self.addEventListener('activate', (event) => {
	event.waitUntil(Promise.all([
		self.clients.claim(),
		caches.delete(CACHE_NAME_ASSETS),
	]));
});

const vfsScope = self.registration.scope+"vfs/";
const vfsData = new Map;

// ===== 请求拦截 =====
self.addEventListener('fetch', (event) => {
	const request = event.request;

	if (request.url.startsWith(vfsScope)) {
		event.respondWith(handleVfsRequest(request, event));
		return;
	}

	if (import.meta.env.DEV) return;
	const url = new URL(request.url);
	if (!IS_ANDROID_BUILD) {
		url.search = url.hash = '';

		if (request.mode === 'navigate' && isIndexUrl(url.href)) {
			event.respondWith(handleIndexRequest(url, request, event));
			return;
		}
		if (ASSETS_URL_PATTERN.test(url.href)) {
			event.respondWith(handleAssetRequest(request, event));
			return;
		}
	}

	const match = BLOB_URL_PATTERN.exec(url.pathname);
	if (match) {
		// 仅用于 Cache Storage 和 LRU，网络请求仍使用原始 URL。
		const key = `https://aint.lan/blobs/${match[1]}`;
		if (request.method === 'GET') {
			event.respondWith(handleGetBlobRequest(request, event, key, match[1]));
		} else if (request.method === 'POST') {
			event.respondWith(handleSetBlobRequest(request, event, key));
		}
	}
});

let rpcId = 1;
const rpcTasks = new Map;

/**
 *
 * @param {number} type
 * @param {any} payload
 * @return {Promise<any>}
 */
const RPC = (type, payload) => new Promise((resolve) => {
	const id = rpcId;
	self.clients.matchAll({ type: 'window' }).then(clients => {
		if (!clients.length) {
			resolve({ error: "无客户端实例运行" });
			return;
		}

		rpcTasks.set(id, resolve);
		const message = [id, type, payload];
		for (let i = 0; i < clients.length; i++) {
			clients[i].postMessage(message);
		}
	});
	rpcId += 2;
});

/**
 * VFS 虚拟服务器实现
 * @param {Request} request
 * @param {FetchEvent} event
 */
const handleVfsRequest = async (request, event) => {
	if (request.method !== 'GET') return new Response("", { status: 405 });

	const parts = request.url.slice(vfsScope.length).split('/');
	const vfsId = parts.shift();
	const params = vfsId.split('@').map(decodeURIComponent);

	let vfs = vfsData.get(vfsId);
	if (!vfs) {
		let timer;
		vfs = await Promise.race([
			RPC(SW_GetVFSInstance,{fs_type: params[0], fs_base: params[1], fs_server: params[2]}),
			new Promise((resolve, reject) => timer = setTimeout(() => resolve({ error: '读取元数据超时' }), 3000))
		]);
		clearTimeout(timer);
		if (vfs.error) return new Response(vfs.error, { status: 503 });

		vfsData.set(vfsId, vfs);
	}

	if (vfs.uri) {
		let headers = request.headers;
		const pat = vfs.pat;
		if (pat) {
			headers = new Headers(headers);
			headers.set('Authorization', 'Bearer '+vfs.pat);
		}

		const url = new URL(vfs.uri+"readRaw?path="+parts.join('/'), location.href);

		const root = params[1];
		if (root) url.searchParams.set('root', root);

		const media = request.destination === 'video' || request.destination === 'audio';
		const options = {
			headers,
			signal: request.signal,
			cache: media ? 'no-store' : 'no-cache',
			referrerPolicy: "no-referrer"
		};

		// 播放器常用 bytes=0- 探测。限制单次预读，让播放器按需续取。
		const range = media && /^bytes=(\d+)-$/.exec(headers.get('range'));
		let upstream;
		if (range) {
			const start = Number(range[1]);
			const end = start + (10 << 20) - 1;
			const bounded = new Headers(headers);
			bounded.set('Range', `bytes=${start}-${end}`);
			upstream = await fetch(url, {...options, headers: bounded});

			// readRaw 对超出 EOF 的 end 返回 416，而不是自动截断。
			if (upstream.status === 416) {
				const size = /^bytes \*\/(\d+)$/.exec(upstream.headers.get('Content-Range'));
				if (size && start < Number(size[1]) && end >= Number(size[1])) {
					await upstream.body?.cancel();
					upstream = await fetch(url, options);
				}
			}
		} else {
			upstream = await fetch(url, options);
		}
		return new Response(upstream.body, upstream);
	} else {
		const paths = parts.map(decodeURIComponent);
		/** @type {FileSystemDirectoryHandle} */
		let handle = vfs.handle;
		/** @type {Blob} */
		let blob;

		if (handle) {
			// FileSystem
			for (const p of paths.slice(0, -1)) handle = await handle.getDirectoryHandle(p);
			blob = await (await handle.getFileHandle(paths.at(-1))).getFile();
		} else {
			// RPC
			let timer;
			const result = await Promise.race([
				RPC(SW_GetVFSData, [vfs, paths]),
				new Promise((resolve, reject) => timer = setTimeout(() => resolve({ error: '读取数据超时' }), 3000))
			]);

			if (result.error) return new Response(result.error, { status: 503 });
		}

		const m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range'));
		if (!m) return new Response(blob, {
			status: 200,
			headers: {
				'Content-Type': getContentType(paths.at(-1)),
				'Accept-Ranges': 'bytes'
			}
		});

		const size = blob.size;

		let start, end;
		const [, s, e] = m;
		if (s === '') {
			const n = Number(e);
			start = Math.max(0, size - n);
			end = size - 1;
		} else {
			start = Number(s);
			end = e === '' ? size - 1 : Math.min(Number(e), size - 1);
		}

		if (start > end || start >= size) {
			return new Response(null, {
				status: 416,
				headers: { 'Content-Range': `bytes */${size}` }
			});
		}

		const chunk = blob.slice(start, end + 1);
		return new Response(chunk, {
			status: 206,
			headers: {
				'Content-Type': getContentType(paths.at(-1)),
				'Content-Length': String(chunk.size),
				'Content-Range': `bytes ${start}-${end}/${size}`,
				'Accept-Ranges': 'bytes'
			}
		});
	}
};

/** 默认容量 = 最大容量, 500 MB */
let CACHE_CAPACITY = 500<<20;
const SUMSIZE = '#SUM';

/**
 * @type {Promise<IDBDatabase>}
 */
const db = new Promise((resolve, reject) => {
	const req = indexedDB.open(APP_NAME+':sw', 2);
	req.onupgradeneeded = (event) => {
		const db = event.target.result;
		const tx = event.target.transaction;

		let caches;

		// FIXME 过完2026年就删
		if (event.oldVersion === 1) {
			caches = tx.objectStore('caches');
			caches.clear();
			caches.delete('blob-cache-v1');
		} else {
			caches = db.createObjectStore('caches', { keyPath: 'url' });
			caches.createIndex('time', 'time');
		}

		caches.put({ url: SUMSIZE, size: 0 });
	};
	req.onsuccess = (event) => resolve(event.target.result);
	req.onerror = reject;
});

// 每次构建更新，触发activate事件
db[APP_VERSION+"/"+BUILD_NUMBER];

// ===== 首页离线回退 =====

/**
 * 判断请求是否指向首页（站点根路径或 index.html）
 * @param {string} url
 * @returns {boolean}
 */
const isIndexUrl = (url) => {
	const {pathname} = new URL(url);
	return pathname.endsWith('/') || pathname.endsWith('/index.html');
};

/**
 * 首页缓存 network-first
 * @param {string} key
 * @param {Request} request
 * @param {FetchEvent} event
 * @returns {Promise<Response>}
 */
const handleIndexRequest = async (key, request, event) => {
	const cache = await caches.open(CACHE_NAME_ASSETS);

	const abort = new AbortController();
	const timer = setTimeout(() => abort.abort(), 3000);

	try {
		const response = await fetch(key, {
			cache: 'no-store',
			redirect: 'follow',
			signal: abort.signal,
		});
		clearTimeout(timer);

		if (response.ok) {
			const isDocument = request.mode === 'navigate';
			const headers = new Headers(response.headers);

			if (isDocument) headers.set('Cross-Origin-Opener-Policy', 'same-origin',);
			headers.set('Cross-Origin-Embedder-Policy', 'credentialless',);

			const coop = new Response(response.body, {
				status: response.status,
				statusText: response.statusText,
				headers,
			});

			event.waitUntil(cache.put(key, coop.clone()).catch(() => {}));
			return coop;
		}
		console.warn('[SW] Index status ' + response.status + ', fallback to cache');
	} catch (err) {
		console.log('[SW] Index fetch failed, fallback to cache', err);
	}

	return await cache.match(key) || Response.error();
};

// ===== 缓存核心逻辑 =====

/**
 * 资源缓存 cache-first
 * @param {Request} request
 * @param {FetchEvent} event
 * @returns {Promise<Response>}
 */
const handleAssetRequest = async (request, event) => {
	const cache = await caches.open(CACHE_NAME_ASSETS);
	const cached = await cache.match(request);
	if (cached) return cached;

	// 浏览器可能发起 opaque 请求，比如背景图
	let response = await fetch(request.url, { mode: 'cors', cache: 'no-store' });
	if (response.ok) {
		const headers = new Headers(response.headers);
		headers.set('Cross-Origin-Embedder-Policy', 'credentialless',);

		response = new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers,
		});

		event.waitUntil(cache.put(request, response.clone()));
	}

	return response;
};

/**
 * 处理 POST 请求，上传成功后预缓存
 * @param {Request} request
 * @param {FetchEvent} event
 * @param {string} key
 */
const handleSetBlobRequest = async (request, event, key) => {
	const blob = await request.blob();

	const response = await fetch(request.url, {
		method: "POST",
		headers: request.headers,
		body: blob
	});

	if (response.status === 200 || response.status === 201) {
		const url = new URL(request.url);
		const name = url.searchParams.get("name");
		const time = url.searchParams.get("time");

		const headers = {
			'Content-Type': blob.type,
			'Content-Length': blob.size,
			'Last-Modified': new Date(parseInt(time, 10) || Date.now()).toUTCString(),
		};
		if (name) headers['Content-Disposition'] = `attachment; filename="${encodeURIComponent(name)}"`;

		const cloned = new Response(blob, {headers});
		const cache = await caches.open(CACHE_NAME);
		handleAddCache(event, key, cloned, cache);
	}
	return response;
};

/**
 * 处理匹配的 blob 请求（缓存优先）
 * @param {Request} request
 * @param {FetchEvent} event
 * @param {string} key
 * @param {string} hash
 * @returns {Promise<Response>}
 */
const handleGetBlobRequest = async (request, event, key, hash) => {
	const cache = await caches.open(CACHE_NAME);
	const cachedResponse = await cache.match(key);

	if (cachedResponse) {
		event.waitUntil(updateAccessTime(key));
		return cachedResponse;
	}

	// 这不标准（Base64URL）但浏览器支持
	const networkResponse = await fetch(request.url, { mode: 'cors', integrity: 'sha256-'+hash });
	if (networkResponse.ok) handleAddCache(event, key, networkResponse.clone(), cache);
	return networkResponse;
};

const handleAddCache = (event, key, response, cache) => {
	const size = parseInt(response.headers.get('content-length'), 10) || 0;
	if (size > CACHE_CAPACITY) return;

	event.waitUntil(
		Promise.all([
			addToCache(key, size),
			cache.put(key, response)
		]).then(() => trimCache(CACHE_CAPACITY))
	);
};


/**
 * 添加缓存条目，更新 currentSize
 * @param {string} url
 * @param {number} size
 */
async function addToCache(url, size) {
	const tx = (await db).transaction('caches', 'readwrite');
	const store = tx.objectStore('caches');

	const getReq = store.get(url);
	getReq.onsuccess = () => {
		const existing = getReq.result;
		if (existing) return;

		console.log('[SW] Add '+url);
		store.put({ url, time: Date.now(), size });

		const sizeReq = store.get(SUMSIZE);
		sizeReq.onsuccess = () => {
			const value = sizeReq.result;
			value.size += size;
			store.put(value);
		};
	};

	await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = reject; });
}

/**
 * 更新指定缓存条目的访问时间
 * @param {string} url 虚拟缓存键
 */
const updateAccessTime = async (url) => {
	const tx = (await db).transaction('caches', 'readwrite');
	const store = tx.objectStore('caches');

	const getReq = store.get(url);
	getReq.onsuccess = () => {
		const entry = getReq.result;
		if (!entry) return;

		const now = Date.now();
		if (now - entry.time > 60000) {
			entry.time = now;
			store.put(entry);
		}
	};

	await new Promise((resolve, reject) => {
		tx.oncomplete = resolve;
		tx.onerror = reject;
	});
};

// ===== 容量管理 =====

/**
 * 获取当前元数据值
 * @returns {Promise<number>}
 */
const readSumSize = async () => {
	const req = (await db).transaction('caches', 'readonly').objectStore('caches').get(SUMSIZE);
	return new Promise((resolve, reject) => {
		req.onsuccess = () => resolve(req.result.size);
		req.onerror = reject;
	});
};

/**
 * LRU 清理：按时间升序遍历缓存，删除最旧条目直到总大小 ≤ maxSize
 * 使用游标避免全量加载，性能优化显著
 * @param {number} maxSize - 最大字节数
 */
const trimCache = async (maxSize) => {
	let currentSize = await readSumSize();
	if (currentSize <= maxSize) return [currentSize, currentSize];

	const init = currentSize;
	const cache = await caches.open(CACHE_NAME);

	const tx = (await db).transaction('caches', 'readwrite');
	const store = tx.objectStore('caches');
	const cursorReq =  store.index('time').openCursor(null, 'next');

	const pendingPromises = [];
	await new Promise((resolve, reject) => {
		tx.oncomplete = resolve;
		tx.onerror = reject;

		cursorReq.onsuccess = (event) => {
			/** @type {IDBCursorWithValue} */
			const cursor = event.target.result;
			if (!cursor || currentSize <= maxSize) {
				store.put({ url: SUMSIZE, size: currentSize });
				return;
			}

			const entry = cursor.value;
			pendingPromises.push(cache.delete(entry.url));
			currentSize -= entry.size;

			cursor.delete();
			cursor.continue();
		};
	});
	await Promise.all(pendingPromises);
	return [init, currentSize];
};

// 自毁兼清理
async function unregisterAndCleanup() {
	await caches.delete(CACHE_NAME);
	await caches.delete(CACHE_NAME_ASSETS);
	(await db).close();
	await new Promise((resolve, reject) => {
		const req = indexedDB.deleteDatabase(APP_NAME+':sw');
		req.onsuccess = resolve;
		req.onerror = reject;
	});
}

// ===== 消息处理 =====
self.addEventListener('message', (event) => {
	const [ id, type, value ] = event.data;
	const client = event.source;

	let fn;

	switch (type) {
		case SW_Response:
			const callback = rpcTasks.get(id);
			if (callback) {
				rpcTasks.delete(id);
				callback(value);
			}
		return;
		case SW_GetCacheUsage:
			fn = readSumSize();
		break;
		case SW_SetCacheCapacity:
			if (typeof value === 'number' && value >= 0) {
				CACHE_CAPACITY = value;
				fn = trimCache(value);
			}
		break;
		case SW_Uninstall:
			fn = unregisterAndCleanup();
		break;
		case SW_ClearVFSCache:
			vfsData.clear();
			client.postMessage([ id, 1 ]);
		return;
	}
	if (fn) event.waitUntil(fn.then((value) => client.postMessage([ id, value ])));
});