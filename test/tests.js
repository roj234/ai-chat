import {testRunner} from "./index.js";
import "./safe-worker.test.js";
import "./markdown.test.js";
import {lorebookMatcherTests} from "./lorebook-matcher.test.js";
import {branchFuzzTests} from "./branch-fuzz.js";

// 纯逻辑用例：Node 下由 test/*.node.test.js 跑同一份定义
for (const [fn, name] of [...lorebookMatcherTests, ...branchFuzzTests]) {
	testRunner.push(fn, name);
}
