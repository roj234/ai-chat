/**
 * Node 测试用的模块桩：取代 BranchManager.js 里那些浏览器/工程强耦合的依赖。
 * 只实现测试真正用到的那部分语义。
 */

/** unconscious.debugSymbol：只要保证同名多次调用拿到同一个 symbol 即可 */
export const debugSymbol = name => Symbol.for("debug." + name);

/** unconscious()：数组原样返回；带 .value 的对象（响应式包装）解包 */
export const unconscious = v =>
	raw.has(v) ? raw.get(v) : Array.isArray(v) ? v : (v && typeof v === "object" && "value" in v ? v.value : v);

export default {debugSymbol, unconscious};

// Legacy 测试只需要区分活动思考与已解包的对象，不模拟订阅。
const raw = new WeakMap();
export const $state = value => {
	if (!value || typeof value !== 'object') return {value};
	const proxy = new Proxy(value, {});
	raw.set(proxy, value);
	return proxy;
};
export const isReactive = v => raw.has(v);
export const $update = () => {};
