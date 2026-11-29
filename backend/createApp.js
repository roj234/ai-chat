import path from 'node:path';

import {App} from "./app.js";
import {registerMessageRoutes} from "./routes/messages.js";
import {registerKVRoutes} from "./routes/kv.js";
import {registerSearchRoutes} from "./routes/search.js";
import {registerLogRoutes} from "./routes/log.js";
import {registerDatabaseRoutes} from "./routes/database.js";
import {registerFsRoutes} from "./routes/file-service.js";
import {BLOB_HASH_REGEX, registerBlobRoutes} from "./routes/blob-storage.js";
import {registerVectorDBRoutes} from "./routes/vectordb.js";
import {proxyHandler, registerSSEProxyRoutes} from "./api-proxy/api-proxy-openai.js";

import {
	ENABLE_SYNC,
	FS_ALLOW_EXEC,
	FS_SERVICE_PAT,
	INTERACTIVE_LOGIN,
	MAX_UPLOAD_SIZE,
	PLUGINS,
	USER_NAMES
} from "./config.js";

import {loadUserData} from "./utils/UserManager.js";
import {PROTOCOL_VERSION} from "./sync.js";
import {checkPAT, generatePAT} from "./utils/PAT.js";
import {registerPairingRoutes} from "./routes/pairing.js";

// Export plugin APIs to globalThis
import "./pluginApi.js";
import {createHash} from "node:crypto";
import {registerTerminalRoutes} from "./routes/fs/terminal.js";
import {pathToFileURL} from "url";
import {msgpack_schema_version} from "../common/wire-compression-schema.js";

/**
 * @param router {AiChatBackend.Router}
 * @param rootDir {string}
 */
const registerSSEProxy = (router, rootDir) => {
	for (const endpoint of ['props', 'models/load', 'models/unload']) {
		const handler = proxyHandler.bind(null, endpoint);
		router.get("/sse/"+endpoint, handler);
		router.post("/sse/"+endpoint, handler);
	}

	router.push("sse/v1");
	registerSSEProxyRoutes(router, rootDir);
	router.pop();
};

const registerPingHandler = (router, cap) => {
	router.post('/ping', async (ctx) => {
		const args = await ctx.readAsObject(1024);
		const hash = createHash("sha256");
		hash.update(args.nonce + 'AiChat');
		ctx.send(200, {
			pong: hash.digest('hex'),
			cap
		});
	});
};

/**
 *
 * @param {string} dataPath
 * @param {string} apiPath
 * @param {string=} workspacePath
 * @return {Promise<AiChatBackend.Router>}
 */
export async function createApp(dataPath, apiPath = "api", workspacePath) {
	const workspace = path.resolve(workspacePath || dataPath+"/workspace");

	/** @type {AiChatBackend.Router} */
	const router = new App((ctx) => {
		let fsRoot = '';

		const urlPath = ctx.path;
		const method = ctx.req.method;
		const {userId} = ctx.params;
		if (userId != null) {
			if (!USER_NAMES.test(userId)) {
				ctx.send(404, { error: "No such user" });
				return true;
			}

			if (/\/sse\/v1\//.test(urlPath)) return;
			if (method === 'POST' && /\/(login)$/.test(urlPath)) return;

			ignorePAT:
			if (INTERACTIVE_LOGIN) {
				const pat = (ctx.req.headers.authorization || '').slice("Bearer ".length);
				if (!pat) {
					if (new RegExp("/blob/"+BLOB_HASH_REGEX+"$").test(urlPath) && method === 'GET') {
						break ignorePAT;
					}

					ctx.send(401, {error: "unauthorized"});
					return true;
				} else {
					loadUserData(dataPath, userId, ctx);
					const valid = checkPAT(pat, ctx)?.capabilities === 1;
					if (!valid) {
						ctx.send(401, {error: "invalid PAT"});
						return true;
					}
				}
			} else {
				loadUserData(dataPath, userId, ctx, true);
			}

			fsRoot = path.join(workspace, userId);
			ctx.fsNoShell = true;
		} else {
			fsRoot = workspace;

			if (workspacePath) {
				const pat = (ctx.req.headers.authorization || '').slice("Bearer ".length);
				if (pat !== FS_SERVICE_PAT) {
					if (typeof FS_SERVICE_PAT === 'object' && Object.hasOwn(FS_SERVICE_PAT, pat)) {
						const {base, shell, terminal} = FS_SERVICE_PAT[pat];
						if (base) fsRoot = path.resolve(fsRoot, base);
						if (!shell) ctx.fsNoShell = true;
						if (!terminal) ctx.fsNoTerminal = true;
					} else {
						ctx.send(401, {error: "invalid PAT"});
						return true;
					}
				}
			}
		}

		const relativePath = ctx.searchParams.get("root");
		if (relativePath) {
			const targetPath = path.resolve(fsRoot, relativePath);
			if (!targetPath.startsWith(fsRoot + path.sep)) {
				ctx.send(403, {error: "Path Traversal"});
				return true;
			}

			fsRoot = targetPath;
		}

		ctx.errorFilter = str => str.replaceAll(fsRoot, "");
		ctx.fsRoot = fsRoot + path.sep;
	});

	router.push(apiPath);

	for (const name of PLUGINS) {
		try {
			const main = path.resolve(import.meta.dirname, 'plugins', name, 'main.js');
			await (await import(pathToFileURL(main))).default(router, workspace);
			console.info("[插件] "+name+" 加载成功");
		} catch (e) {
			console.error("[插件] "+name+" 加载失败");
			console.error(e);
		}
	}

	if (workspacePath) {
		router.push("fs");
		await registerFsRoutes(router, FS_ALLOW_EXEC, dataPath);
		if (FS_ALLOW_EXEC) registerTerminalRoutes(router);
		router.pop();
		const caps = ['fs'];
		if (FS_ALLOW_EXEC) caps.push('sh');
		registerPingHandler(router, caps);
		router.pop();
		return router;
	}

	registerSSEProxy(router, dataPath);

	router.push('v2/:userId');

	router.push("fs");
	await registerFsRoutes(router, false, dataPath);
	router.pop();

	registerSSEProxy(router, dataPath);

	const batchTypes = {
		/**
		 * @param {AiChatBackend.RouteContext} ctx
		 */
		sync: (_, ctx) => {
			if (!ENABLE_SYNC) return null;
			const base = '@sync';
			const queries = [];
			const {accept = '', ['x-sv']: x_msv} = ctx.req.headers;

			const userId = ctx.params.userId;
			if (userId) queries.push("u="+encodeURIComponent(userId));
			if (INTERACTIVE_LOGIN) queries.push("t="+generatePAT(ctx, {
				capabilities: 2,
				validUntil: Math.trunc(Date.now() / 1000) + 300
			}));
			if (accept.includes('application/vnd.msgpack') && x_msv === msgpack_schema_version) queries.push('m=1');
			return base+"?"+queries.join("&");
		},
		version: () => [PROTOCOL_VERSION, MAX_UPLOAD_SIZE]
	};

	/**
	 *
	 * @param {AiChatBackend.RouteContext} ctx
	 * @param {Array<[string, *]>} body
	 * @return {Promise<*[]>}
	 */
	async function handleBatch(ctx, body) {
		if (!Array.isArray(body) || !body.every(item => Array.isArray(item) && item.length === 2)) {
			ctx.send(500, { error: "invalid body" });
			return;
		}

		const rejectors = ctx.variables;
		const sync = router.sync;
		let out = [];
		const promises = [];
		for (const [func, value] of body) {
			let result;
			const handler = batchTypes[func];
			if (!handler) {
				result = { error: "unknown function "+func };
			} else {
				try {
					const resp = await handler(value, ctx);
					//let toReject = [...rejectors];
					rejectors.length = 0;

					/*if (resp instanceof Promise) {
						const size = out.length;
						promises.push(resp.catch(e => {
							toReject.forEach(reject => reject(e));
							console.error(e);
							return { error: e.message };
						}).then(result => {
							toReject.forEach(reject => reject("No value specified"));
							out[size] = result;
							sync?.onBatch(ctx, func, value, result);
						}));
					} else */{
						result = resp;
						sync?.onBatch(ctx, func, value, result);
					}
				} catch (e) {
					rejectors.forEach(reject => reject(e));
					rejectors.length = 0;

					console.error(e);
					result = { error: e.message };
				}
			}
			out.push(result);
		}

		await Promise.all(promises);
		return out;
	}

	router.post('/batch', async (ctx) => {
		const body = await ctx.readAsObject(4194304);
		const out = await handleBatch(ctx, body);
		if (out) ctx.send(200, out);
	});

	registerPingHandler(router, ['db','fs']);

	if (INTERACTIVE_LOGIN) {
		registerPairingRoutes(router, dataPath);
	} else {
		router.post('/login', (ctx) => {
			ctx.res.writeHead(200, { 'Content-Type': 'text/event-stream' });
			ctx.res.end(`data: {"skip":1}\n\ndata: [DONE]\n\n`);
		});
	}

	registerMessageRoutes(batchTypes);
	registerKVRoutes(batchTypes);
	registerSearchRoutes(router);
	registerLogRoutes(router, batchTypes);
	registerDatabaseRoutes(router, dataPath);
	registerBlobRoutes(router, batchTypes, dataPath+'/blobs');
	registerVectorDBRoutes(router, dataPath);

	router.pop();
	router.pop();

	return router;
}
