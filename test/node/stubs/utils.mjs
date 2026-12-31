/**
 * Node 测试用的 src/utils/utils.js 桩。
 * 真实文件里有 JSX（`<div>`），Node 无法解析，所以只搬纯函数过来。
 */
import {unconscious} from "./unconscious.mjs";

export const getRandomString = length =>
	Math.random().toString(36).slice(2, 2 + Math.max(1, length));

/** 与真实实现保持一致：从消息 content 里取出文本 */
export const getTextContent = m => {
	const content = unconscious(m.content);
	return Array.isArray(content)
		? content.filter(e => e.type === "text").map(e => e.text).join("\n\n")
		: typeof content === "string" ? content : null;
};

export const prettyError = String;

export const cloneNamed = (obj, keys) => Object.fromEntries(keys.filter(k => k in obj).map(k => [k, obj[k]]));
