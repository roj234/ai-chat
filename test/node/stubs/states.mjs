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
