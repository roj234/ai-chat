/**
 * Node 测试用的 states.js 桩。
 * BRANCH_MANAGER 必须和被测模块拿到同一个 symbol，所以统一从这里导出。
 */
export const BRANCH_MANAGER = Symbol.for("BranchManager");

export const EVENT_BUS = {
	post() {},
	on() {},
	off() {},
};

/** 响应式消息数组（BranchManager 里只会跟 path 比引用） */
export const messages = {value: []};

export const auxMainlyTouch = true;
export const STREAM_SIGNAL = Symbol('StreamSignal');

export {finishReasonOf} from '../../../src/message-roles.js';

// database.js 集成测试
export const config = {}, conversations = [], selectedConversation = {value: null};
export const LOCKED = Symbol('Locked');

export const
	// 普通、不持久化、无特殊内部行为的虚拟消息。
	VID_VIRTUAL = -1,

	// 参与数据库事务（保存中）
	VID_DATABASE_TRANSACTION = -2,
	// 生成中的助手消息
	VID_ASSISTANT_GENERATING = -3,
	// 暂时没有特殊功能，只是标记这条消息不是由用户发出的
	VID_FAKE_LAST_USER = -4,
	// 分支根节点
	VID_BRANCH_SENTRY = -5,
	// 编辑并重发的预览状态
	VID_BRANCH_PREVIEW = -6;

export const updateConversationListUI = {};
