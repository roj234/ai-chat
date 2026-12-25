import {prettyError} from '../utils/pretty-error.ts';

export const ERROR_ACTION_CONTINUE = 1, ERROR_ACTION_RETRY = 2;

const RETRYABLE_4XX = new Set([408, 425, 429]);
export const isRetryableState = status => status >= 500 ? status !== 501 : RETRYABLE_4XX.has(status);

/**
 * @param {AiChat.Message} message
 * @returns {AiChat.ErrorPart | void}
 */
export const describeMessageError = message => {
	const error = message.error;
	if (!error) {
		const partial = message.partial;
		let title = partial === 'length' ? '达到最大输出长度' : partial === 'interrupt' ? '已中断生成' : null;
		if (!title) return;
		return { type: 'error', title, action: ERROR_ACTION_CONTINUE, key: message };
	}

	let title = '本轮运行失败', action, detail = error.message;
	switch (error.name) {
		case 'disconnect': title = '网络连接中断'; action = ERROR_ACTION_CONTINUE; break;
		case 'refusal': title = '输出被内容审核拒绝'; break;
		case 'early_stop': title = '服务端提前断开连接'; action = ERROR_ACTION_RETRY; break;
		case 'network_error': title = `API 请求失败 (${error.status})`; action = isRetryableState(error.status) ? ERROR_ACTION_RETRY : 0; break;
		case 'stream_error': title = 'SSE 流错误'; action = ERROR_ACTION_RETRY; break;
		case 'prompt_error': title = '系统提示词构造失败'; break;
		case 'context_limit': title = '上下文已满'; detail = `已使用 ${error.usage} / ${error.limit} tokens`; break;
		case 'turn_limit': title = '达到最大轮数限制'; detail = `最多 ${error.limit} 轮`; break;
		case 'illegal_tool_call': title = '非法工具调用'; detail = '当前未启用工具，但模型返回了工具调用。请检查供应商配置。'; break;
		case 'cache_expired': title = '消息引用失效'; detail = '消息数量可能超过后端缓存上限，或并发对话过多。可稍后重试，或在供应商配置中关闭【消息引用】。'; action = ERROR_ACTION_RETRY; break;
		default: {
			const text = prettyError(error);
			const index = text.indexOf('\n');
			if (index > 0) {
				title = text.slice(0, index);
				detail = text.slice(index + 1);
			} else {
				detail = text;
			}
		}
	}

	return { type: 'error', title, action, detail, key: message };
};
