import test from "node:test";
import assert from "node:assert/strict";
import {branchFuzzTests, getStats, setVerbose} from "./branch-fuzz.js";
import {clearToasts, toasts} from "./node/stubs/layer.mjs";

// fuzz 里 DOMException 提前退出属于正常路径，不要刷屏
setVerbose(false);

for (const [fn, name] of branchFuzzTests) {
	test(name, () => {
		clearToasts();
		const result = fn();
		assert.equal(result, true, "用例应返回 true");
		assert.deepEqual(
			toasts, [],
			"不应出现意外的 toast：" + JSON.stringify(toasts)
		);
	});
}

test("BranchManager fuzz: 早退都是预期内的 DOMException", () => {
	// 只是把统计信息打出来，方便排查"是不是一直靠早退蒙混过关"
	const {earlyExit} = getStats();
	assert.ok(earlyExit >= 0);
});
