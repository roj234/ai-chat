import test from 'node:test';
import assert from 'node:assert/strict';
import {conversationLock, lockConversation, unlockConversation} from '../src/conversation-lock.js';
import {EVENT_BUS} from '../src/states.js';

test('选中会话和请求分别持锁，切换会话后等最后一个持有者释放再通知', t => {
	const post = t.mock.method(EVENT_BUS, 'post');
	lockConversation(1);
	lockConversation(1);
	unlockConversation(1);
	lockConversation(2);
	assert.equal(conversationLock.get(1), 1);
	unlockConversation(1);
	unlockConversation(2);
	assert.equal(conversationLock.size, 0);
	assert.deepEqual(post.mock.calls.map(call => call.arguments), [
		[['lock'], 1], [['lock'], 2], [['unlock'], 1], [['unlock'], 2]
	]);
});
