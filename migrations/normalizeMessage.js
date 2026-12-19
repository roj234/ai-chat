/** 原地转换旧版消息。只遍历工具结构，不触碰插件自定义 payload。 */
function migrate(message) {
	const calls = message.tool_calls ?? [];
	let changed = false;
	if (Object.hasOwn(message, 'tool_responses')) {
		const results = message.tool_responses ?? [];
		if (!Array.isArray(results)) throw new Error('非法 tool_responses');
		results.forEach((result, i) => {
			if (result == null) return;
			const call = calls[i];
			if (!call) throw new Error(`工具结果 ${i} 无对应调用`);
			if (call.result != null && Object.keys(call.result).length) {
				if (Object.keys(result).length) throw new Error(`工具结果 ${i} 新旧数据冲突`);
			} else call.result = result;
		});
		delete message.tool_responses;
		changed = true;
	}

	if (Object.hasOwn(message, 'finish_reason')) {
		delete message.finish_reason;
		changed = true;
	}

	for (const call of calls) {
		const nested = call.result?.delegatedCalls;
		if (!nested) continue;
		if (!Array.isArray(nested)) {
			if (!Array.isArray(nested.tool_calls)) throw new Error('非法 delegatedCalls');
			migrate(nested);
			call.result.delegatedCalls = nested.tool_calls;
			changed = true;
		}
	}
	return changed;
}

export function normalizeMessage(table, data) {
	if (table === 'messages') return migrate(data);
	let changed = false;
	for (const list of [data.pendingMessages, data.messages]) {
		for (const message of list ?? []) if (migrate(message)) changed = true;
	}
	return changed;
}