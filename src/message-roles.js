/**
 * @type {Record<string, AiChat.DnD.CustomMessageRole>}
 */
export const MessageRoles = {};
export const EditableMessageRoles = new Set(["system", "user", "assistant"]);

/**
 * @param {AiChat.Message} message
 * @return {boolean}
 */
export const isUserMessage = ({role}) => role === 'user' || MessageRoles[role]?.role === 'user';
/**
 * @param {AiChat.Message} message
 * @return {boolean}
 */
export const isAssistantMessage = ({role}) => role === 'assistant' || MessageRoles[role]?.role === 'assistant';

/**
 * 维持旧版本语义，生成中返回空字符串
 * @param {AiChat.Message} message
 */
export const finishReasonOf = (message) => {
	if (!message || !isAssistantMessage(message)) return;

	const partial = message.partial;
	if (partial) return partial === 'generating' ? '' : partial;
	if (message.error) return 'error';
	if (message.tool_calls?.length) return 'tool_calls';
	return 'stop';
};
