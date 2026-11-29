import test from "node:test";
import assert from "node:assert/strict";
import {lorebookMatcherTests} from "./lorebook-matcher.test.js";

for (const [fn, name] of lorebookMatcherTests) {
	test(name, () => {
		assert.equal(fn(), true, "用例应返回 true");
	});
}
