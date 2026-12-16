import {
	SYNC_CONFLICT,
	SYNC_CONVERSATION,
	SYNC_CONVERSATION_DEL,
	SYNC_COUNTERS,
	SYNC_DM,
	SYNC_DM_QUERY,
	SYNC_ERROR,
	SYNC_INIT,
	SYNC_KV,
	SYNC_KVS,
	SYNC_KVS_DEL,
	SYNC_LOCKED,
	SYNC_MESSAGE,
	SYNC_MESSAGE_DEL,
	SYNC_PING,
	SYNC_READERS,
	SYNC_RELEASED,
	SYNC_RESOLVE,
	SYNC_RPC,
	SYNC_SEND_TO_OWNER,
	SYNC_UNLOCKED
} from "./sync.js";
import {ENABLE_CHATROOM, INTERACTIVE_LOGIN, USER_NAMES} from "./config.js";
import {checkPAT} from "./utils/PAT.js";
import {loadUserData} from "./utils/UserManager.js";
import {decodeMsg, encodeMsg} from "@roj234/msgpack";
import {msgpack_schema} from "/common/wire-compression-schema.js";

/**
 *
 * @param {string} DATA_PATH
 * @return {(function({req: http.IncomingMessage, secure: boolean, origin: string}, function(boolean, number=, string=, Headers=): void): void)|*}
 */
export const createSyncValidateMiddleware = (DATA_PATH) => /**
	 * @param {{ req: http.IncomingMessage, secure: boolean, origin: string }} info
	 * @param {(allowed: boolean, code?: number, message?: string, headers?: Headers) => void} cb
	 */({req}, cb) => {

	const baseUrl = `http://${req.headers.host}`;
	const myUrl = new URL(req.url, baseUrl);

	const userId = myUrl.searchParams.get('u');
	if (!USER_NAMES.test(userId)) {
		cb(false, 403, "No such user");
		return true;
	}

	const emulatedCtx = { req };
	loadUserData(DATA_PATH, userId, emulatedCtx);

	const pat = myUrl.searchParams.get('t');
	if (INTERACTIVE_LOGIN && checkPAT(pat || "", emulatedCtx)?.capabilities !== 2) {
		cb(false, 401, "invalid token");
		return;
	}

	req._msgpack = !!myUrl.searchParams.get('m');
	req._userId = userId;
	cb(true);
}

/**
 * @typedef {
 *     locked: Map<number, boolean>,
 *     ws: WebSocket,
 *     id: number
 * } Client
 */

/**
 *
 * @param {import("@roj234/ws").WebSocketServer} wss
 * @return {AiChatBackend.SyncManager}
 */
export function createSyncManager(wss) {
	/**
	 * @type {Map<string, [Set<Client>, number[], number]>}
	 */
	const users = new Map;

	wss.on('connection', (ws, req) => {
		/** @type {Set<Client>} */
		let clients;
		/** @type {number[]} */
		let counters;

		/** @type {string} */
		const userId = req._userId;
		let perUserState = users.get(userId);
		if (!perUserState) users.set(userId, perUserState = [clients = new Set(), counters = [0, 0], 0]);
		else [clients, counters] = perUserState;
		const clientId = ++perUserState[2];

		// noinspection JSBitwiseOperatorUsage
		const encode = req._msgpack ? (data) => encodeMsg(data, msgpack_schema) : JSON.stringify;

		/** @type {Map<number, boolean>} */
		const myLocked = new Map;
		const self = {
			locked: myLocked,
			ws,
			id: clientId,
			msgpack: req._msgpack
		};

		const allClientIds = [...clients].map(x => x.id);
		{
			let locked = new Set;
			// AI常见误区：读锁也被当作"已锁定"发给客户端，客户端会把这些对话标记为 LOCKED 显示，但实际上读锁不应该阻塞别人。
			// 但是我的设计必然存在写者，不可能只有读者，所以这个问题不存在
			for (const client of clients) client.locked.keys().forEach(item => locked.add(item));
			locked.delete(0);

			ws.send(encode([
				SYNC_INIT,
				[
					allClientIds,
					[...locked],
					clientId,
					counters
				]
			]));

			/*allClientIds.push(clientId);
			for (let client of clients) {
				client.ws.send(encode([
					SYNC_CLIENTS,
					allClientIds
				]));
			}*/
		}

		clients.add(self);

		ws.on('error', (err) => {
			console.error('WS连接错误:', err.message);
		});

		ws.on('close', () => {
			clients.delete(self);
			for (const [id, writeLock] of myLocked.entries()) {
				if (writeLock) onUnlock(id);
			}
			if (!clients.size) users.delete(userId);
		});

		function updateReaderCount(id) {
			let owner;
			let count = 0;
			for (let client of clients) {
				if (client.locked.has(id)) {
					if (client.locked.get(id)) {
						owner = client;
					} else {
						count = 1;
						break;
					}
				}
			}

			owner?.ws.send(encode([
				SYNC_READERS,
				[
					id,
					count
				]
			]));
		}

		function onUnlock(id) {
			const owner = sendToLockOwner(id, [
				SYNC_RELEASED,
				id
			], true);
			if (!owner) {
				broadcastExcludeSelf([
					SYNC_UNLOCKED,
					id
				]);
			} else {
				if (id !== 0) {
					clients.has(self) && self.ws.send(encode([
						SYNC_LOCKED,
						id
					]));
				}

				// 自动升级
				owner.locked.set(id, true);
				updateReaderCount(id);
			}
		}

		function findLockOwner(id) {
			for (const client of clients) {
				if (client !== self && client.locked.get(id))
					return client;
			}
		}

		function sendToLockOwner(id, data, allowReader) {
			const body = encode(data);
			let reader;
			for (const client of clients) {
				if (client !== self) {
					if (client.locked.get(id)) {
						if (id !== 0) client.ws.send(body);
						return client;
					}
					if (client.locked.has(id)) {
						reader = client;
					}
				}
			}

			// 如果没有写持有者，将消息发给随机的读持有者，让它升级
			if (allowReader && reader) {
				if (id !== 0) reader.ws.send(body);
				return reader;
			}
		}

		function broadcastExcludeSelf(data, target = clients) {
			if (data[1] === 0) return;

			const body = encode(data);
			for (const client of target) {
				if (client !== self) client.ws.send(body);
			}
		}

		ws.on('message', async (message, isBinary) => {
			try {
				const [type, data] = isBinary ? decodeMsg(message, {schema: msgpack_schema}) : JSON.parse(message.toString());
				switch (type) {
					default: throw new DOMException("unknown message from client "+clientId);

					case SYNC_DM_QUERY: {
						if (!ENABLE_CHATROOM) return;
						const target = users.get(data);
						ws.send(encode([
							SYNC_DM_QUERY,
							!target ? [] : [...target[0]].map(x => x.id)
						]));
					}
					break;
					case SYNC_DM: {
						if (!ENABLE_CHATROOM) return;
						let [toUser, message, toClientId] = data;
						const target = users.get(toUser);
						if (!target) {
							ws.send(encode([
								SYNC_DM,
								[null, Date.now(), { code: 1, error: "user offline" }]
							]));
							return;
						}

						let c;
						for (let client of target[0]) {
							c = client;
							if (client.id === toClientId) break;
						}
						c.ws.send(encode([
							SYNC_DM,
							[userId, Date.now(), message]
						]));
					}
					break;

					case SYNC_RPC: {
						const [targetClientId, payload] = data;
						for (let client of clients) {
							if (client.id === targetClientId) {
								const body = encode([
									SYNC_RPC,
									[
										clientId,
										payload
									]
								]);
								client.ws.send(body);
								return;
							}
						}
						ws.send(encode([
							SYNC_RPC,
							[
								targetClientId,
								[-1]
							]
						]));
					}
					break;
					case SYNC_SEND_TO_OWNER: {
						const [targetOwner, payload] = data;
						const owner = sendToLockOwner(targetOwner, [
							SYNC_RPC,
							[
								clientId,
								payload
							]
						]);
						if (!owner) {
							ws.send(encode([
								SYNC_RPC,
								[
									targetOwner,
									[-2]
								]
							]));
						}
					}
					break;

					case SYNC_PING: ws.send(encode([SYNC_PING])); break;
					// 消息锁管理
					case SYNC_RESOLVE:
						if (typeof data !== "number" || data === 0) return;

						// 强制解锁
						if (myLocked.has(data)) {
							const owner = sendToLockOwner(data, [
								SYNC_RESOLVE,
								data
							]);
							// 切到读锁
							if (owner) owner.locked.set(data, false);
							// 升级为写锁
							myLocked.set(data, true);

							ws.send(encode([SYNC_RELEASED, data]));
						}
					break;
					case SYNC_LOCKED: {
						if (typeof data !== "number") return;

						const owner = findLockOwner(data);
						if (owner) {
							// false => 读锁
							myLocked.set(data, false);

							const syncReaders = encode([
								SYNC_READERS,
								[ data, 1 ]
							]);

							if (data !== 0) {
								ws.send(encode([
									SYNC_CONFLICT,
									data
								]));
							} else {
								ws.send(syncReaders);
							}
							owner.ws.send(syncReaders);
						} else {
							// true => 写锁
							myLocked.set(data, true);
							broadcastExcludeSelf([
								SYNC_LOCKED,
								data
							]);
						}
					}
					break;
					case SYNC_UNLOCKED: {
						if (typeof data !== "number") return;

						const writeLock = myLocked.get(data);
						if (!myLocked.delete(data)) return;
						if (writeLock) onUnlock(data);
						else updateReaderCount(data);
					}
					break;
				}
			} catch (e) {
				console.error(e);
				ws.send(encode([SYNC_ERROR, { status: 400, message: e.message || e }]));
				ws.close();
			}
		});
	});

	return {
		/**
		 *
		 * @param {AiChatBackend.RouteContext} ctx
		 * @param {string} func
		 * @param {*} body
		 * @param resp
		 */
		onBatch(ctx, func, body, resp) {
			// 失败的请求不发送
			if (resp?.error) return;

			const clientId = parseInt(ctx.req.headers['x-ci']);
			let shouldSend = (client) => client.id !== clientId;

			let code;
			switch (func) {
				default: return;
				case 'conversation/upsert':
					code = SYNC_CONVERSATION;
					body.id = resp;
				break;
				case 'conversation/delete':
					if (false === resp) return;
					code = SYNC_CONVERSATION_DEL;
					body = {id: body};
				break;
				case 'message/upsert':
					code = SYNC_MESSAGE;
					body.id = resp;
					shouldSend = (client) => client.id !== clientId && client.locked.has(body.owner);
				break;
				case 'message/delete':
					if (false === resp) return;
					code = SYNC_MESSAGE_DEL;
					body = {id: body, owner: resp};
					shouldSend = (client) => client.id !== clientId && client.locked.has(resp);
				break;
				case 'kv/set':
					code = SYNC_KV;
				break;
				case 'kv/delete':
					code = SYNC_KV;
					body = [body];
				break;
				case 'kvs/upsert':
					code = SYNC_KVS;
					body = [body.type, body.name, body.$ === '=' ? body.v.meta : body.meta];
				break;
				case 'kvs/delete':
					code = SYNC_KVS_DEL;
				break;
			}

			const data = users.get(ctx.params.userId);
			if (!data) return;

			const [clients, counters] = data;

			let msgpackBody, jsonBody, sender;
			for (const client of clients) {
				if (shouldSend(client)) {
					let body1;
					if (client.msgpack) {
						body1 = msgpackBody ??= encodeMsg([code, body], msgpack_schema);
					} else {
						body1 = jsonBody ??= JSON.stringify([code, body]);
					}
					client.ws.send(body1);
				}

				if (client.id === clientId) sender = client;
			}

			if (func[0] === 'k') counters[0]++;
			else if (func[0] === 'c') counters[1]++;
			else return;

			if (sender) sender.ws.send(sender.msgpack ? JSON.stringify([SYNC_COUNTERS, counters]) : encodeMsg([SYNC_COUNTERS, counters]));
		}
	};
}