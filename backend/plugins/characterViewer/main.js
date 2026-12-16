const {decompressGeneric} = globalThis.AiChatAPI;

export default function (router) {
	router.push('v2/:userId/cards');
	registerCardStorageRoutes(router);
	router.pop();
}

/**
 * 现在角色卡以 type = 'st|char' 存储在 kvs 表中。
 * 每个卡片的 data（压缩 JSON）包含所有字段，包括
 * image: { hash: string } 用于外部图片引用。
 * 图像二进制数据不再存储，图像接口已移除。
 */
function registerCardStorageRoutes(router) {
	const CARD_TYPE = 'st|char';

	function readCard(item) {
		/**
		 * @type {AiChat.DnD.MyCharacter}
		 */
		const chr = decompressGeneric(item.data);
		return {
			name: item.name,
			image: chr.image,
			tags: chr.tags,
			description: chr.description,
			time: chr.time,
			creator: chr.creator,
			creatorNotes: chr.creatorNotes,
		};
	}

	// GET /cards — 列表（支持分页与搜索）
	router.get('/', ctx => {
		const { db } = ctx;
		const { search, page = 1, limit = 20 } = ctx.query;
		const pageNum = Math.max(1, parseInt(page) || 1);
		const pageSize = Math.min(100, Math.max(1, parseInt(limit) || 20));

		const start = (pageNum - 1) * pageSize;
		const select = 'SELECT name, data FROM kvs WHERE type = ? ORDER BY name';
		if (!search) {
			const {total} = db.prepare('SELECT COUNT(*) AS total FROM kvs WHERE type = ?').get(CARD_TYPE);
			const data = start >= total ? [] : db.prepare(select + ' LIMIT ? OFFSET ?').all(CARD_TYPE, pageSize, start).map(readCard);
			return ctx.send(200, {total, data});
		}

		// 搜索字段在压缩数据中，按匹配顺序分页，只保留当前页。
		const q = String(search).toLowerCase();
		const data = [];
		let total = 0;
		for (const row of db.prepare(select).iterate(CARD_TYPE)) {
			const c = readCard(row);
			if (![c.name, c.tags, c.description, c.creator, c.creatorNotes].some(f => f != null && String(f).toLowerCase().includes(q))) continue;
			if (total >= start && data.length < pageSize) data.push(c);
			total++;
		}
		ctx.send(200, {total, data});
	});
}
