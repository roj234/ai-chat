import * as codec from '/backend/utils/compression.js';
import {normalizeMessage} from "./normalizeMessage.js";

export async function migrate530_SQLite(db) {
	const tables = [
		['messages', 'id', codec.decompressMessage, codec.compressMessage],
		['conversations', 'id', codec.decompressConversation, codec.compressConversation],
		['kvs', 'name', codec.decompressorKVS('assistant'), data => codec.compressKVS(data, 'assistant')],
	];
	const counts = {};
	db.exec('BEGIN IMMEDIATE');
	try {
		for (const [table, key, decode, encode] of tables) {
			counts[table] = 0;
			const filter = table === 'kvs' ? "type='assistant' AND " : '';
			const page = condition => db.prepare(`SELECT ${key}, data FROM ${table} WHERE ${filter}${condition} ORDER BY ${key} LIMIT 128`);
			const first = page("1"), next = page(`${key} > ?`);
			const update = db.prepare(`UPDATE ${table} SET data=? WHERE ${filter}${key}=?`);
			let last = null;
			while (true) {
				const rows = last === null ? first.all() : next.all(last);
				if (!rows.length) break;
				for (const row of rows) {
					last = row[key];
					try {
						const data = decode(row.data);
						if (!normalizeMessage(table, data)) continue;
						const packed = await encode(data);
						update.run(packed, last);
						counts[table]++;
					} catch (cause) {
						throw new Error(`${table}:${last} 迁移失败`, {cause});
					}
				}
			}
		}
		db.exec('COMMIT');
		return counts;
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
}
