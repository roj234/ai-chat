import {normalizeMessage} from "./normalizeMessage.js";

export const migrate530_Local = tx => {
	const counts = {messages: 0, conversations: 0, kvs: 0};

	for (const table of Object.keys(counts)) {
		const req = tx.objectStore(table).openCursor();
		req.onsuccess = () => {
			const cursor = req.result;
			if (!cursor) return;
			try {
				const data = cursor.value;
				if ((table !== 'kvs' || data.type === 'assistant') && normalizeMessage(table, data)) {
					cursor.update(data);
					counts[table]++;
				}
				cursor.continue();
			} catch (error) {
				tx.abort();
			}
		};
	}
};
