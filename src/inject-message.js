import {EVENT_BUS, finishReasonOf, LOCKED, runningConversations, updateMessageIf,} from "/src/states.js";
import {getMessages, updateConversation} from "/src/database.js";
import {submitUserChatMessage} from "./api-request.js";
import {lockConversation, unlockConversation} from "./conversation-lock.js";
import {getImmediateMessages} from "./database.js";
import {debugSymbol} from "@roj234/shared";

const IS_CLONED = debugSymbol("AppendedByFn");
/**
 *
 * @param {string} text
 * @param {OpenAI.Message} msg
 */
export const appendText = (text, msg) => {
	const content = msg.content;
	if (Array.isArray(content)) {
		const last = content.at(-1);
		if (last[IS_CLONED]) {
			last.text += text;
		} else {
			msg.content = [...content, {
				type: "text",
				text: text,
				[IS_CLONED]: true
			}];
		}
	} else {
		msg.content += text;
	}
};


function doInsert(last, msgs, items) {
	const deferred = [];
	const flag = finishReasonOf(last) !== 'stop';
	for (let item of items) {
		if (item.defer) {
			if (flag) {
				deferred.push(item);
				continue;
			}
		}
		delete item.defer;

		const currLast = msgs.at(-1);
		/*if (item.label && currLast.label === item.label && !Array.isArray(currLast.content) && !Array.isArray(item.content)) {
			currLast.content += item.content;
		} else */{
			msgs.push(item);
		}
	}

	return deferred;
}

const NEEDS_CONTINUE = debugSymbol("NeedsContinue");

/**
 * 向会话注入消息。
 *
 * @param {AiChat.Conversation} conv
 * @param {AiChat.Message} items
 */
export const injectMessages = async (conv, ...items) => {
	if (conv[LOCKED]) return;

	if (!runningConversations.has(conv.id)) {
		let msgs;
		lockConversation(conv.id);
		try {
			msgs = await getMessages(conv);
			const last = msgs.at(-1);
			if (!deniesAppend(last) && !runningConversations.has(conv.id)) {
				const remain = doInsert(last, msgs, items);
				if (remain.length) {
					(conv.pendingMessages??=[]).push(...remain);
				}
				if (remain.length < items.length) {
					submitUserChatMessage(true, conv, true).then(e => {
						if (e === false) conv[NEEDS_CONTINUE] = 1;
					})
				}

				await updateConversation(conv, msgs);
				return true;
			}
		} finally {
			unlockConversation(conv.id);
		}
	}

	(conv.pendingMessages??=[]).push(...items);
	EVENT_BUS.post(['messageInject', 'pending'], conv);
	await updateConversation(conv);
	return false;
};

/**
 *
 * @param {AiChat.Message} m
 * @return {boolean}
 */
export const deniesAppend = m => {
	const r = finishReasonOf(m);
	return r && r !== 'stop' && r !== 'tool_calls';
};

/**
 *
 * @param {AiChat.Conversation} conv
 * @param {AiChat.Message[]} messages
 * @param {AiChat.Message} [last]
 * @return {void | Promise<void>}
 */
const flushNotifications = (conv, messages, last) => {
	const pm = conv.pendingMessages;
	if (pm && !conv[LOCKED]) {
		if (!last) {
			last = messages.at(-1);
			if (deniesAppend(last)) return;
		}

		const remain = doInsert(last, messages, pm);
		if (remain.length) conv.pendingMessages = remain;
		else delete conv.pendingMessages;
		if (remain.length === pm.length) return;

		updateMessageIf(conv);
		EVENT_BUS.post(['messageInject', 'flushed'], conv);
		return updateConversation(conv, messages).then(() => {
			if (conv.pendingMessages) return flushNotifications(conv, messages, last);
		});
	}
}

EVENT_BUS.on(['loopReq'], conv => flushNotifications(conv, getImmediateMessages(conv)));
EVENT_BUS.on(['loopResp'], (conv, ev) => {
	const p = flushNotifications(conv, getImmediateMessages(conv));
	if (p || conv[NEEDS_CONTINUE]) {
		delete conv[NEEDS_CONTINUE];

		const origKind = ev[1];
		if (origKind === 'stop' || origKind === 'wait')
			ev[1] = 'inject';
		return p;
	}
});
