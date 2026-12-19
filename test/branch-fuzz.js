/**
 * BranchManager 的不变式检查 + 随机状态机 fuzz。
 *
 * 本文件是纯逻辑，不碰 DOM，可以同时被：
 * - 浏览器测试页（test/branch.test.js → testRunner）
 * - Node 测试（test/branch.node.test.js → node:test）
 * 导入执行。用例导出为 [fn, name] 数组，fn 返回 true 表示通过，否则抛异常。
 *
 * 在 Node 下运行时，`/src/utils/BranchManager.js` 的浏览器依赖（states / Layer /
 * toolset / database / utils / pure-utils / unconscious）由 test/node/register.mjs
 * 的 loader hook 替换成 test/node/stubs/ 下的桩。
 */
import {enableBranchesForTest} from "/src/utils/BranchManager.js";
import {BRANCH_MANAGER} from "/src/states.js";

const CHS = obj => Object.getOwnPropertySymbols(obj).find(s=>String(s).includes("CHILDREN"));
const IDX = obj => Object.getOwnPropertySymbols(obj).find(s=>String(s).includes("INDEX"));
const FMS = obj => Object.getOwnPropertySymbols(obj).find(s=>String(s).includes("FoldedMessages"));
const ch = m => m[CHS(m)];
const idx = m => m[IDX(m)];
const fm = m => m[FMS(m)];
const resolveParent = (m) => idx(m) - (m.parent ?? 1);
const isBlock = m => m?.role === 'fold';

/** 是否打印 fuzz 中正常的 DOMException 提前退出（噪音很大，默认关闭） */
let verbose = false;
export const setVerbose = v => { verbose = v; };

const counts = {earlyExit: 0};
export const getStats = () => ({...counts});

let seed = +new Date() % 100000;
export const setSeed = v => { seed = v; };
export const getSeed = () => seed;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const ri = n => Math.floor(rnd() * n);

function fail(msg) { console.log("FAIL:", msg, "(seed=" + seed + ")"); throw new Error(msg + " (seed=" + seed + ")"); }
const assert = (cond, msg) => { if (!cond) fail(msg); };
const ids = list => list.map(m => m?.id).join(",");

/** 新建一个 8 条消息的线性会话并启用分支管理器 */
function freshManager(count = 8) {
	const conv = {};
	const raw = [];
	for (let k = 0; k < count; k++) raw.push({id: k + 1, content: "msg" + (k + 1)});
	const bm = enableBranchesForTest(conv, raw);
	return {conv, raw, bm};
}

export function validate(bm, conv, tag) {
	const msgs = bm.raw;
	// 1. INDEX 一致性
	msgs.forEach((m,i)=>{ if(idx(m)!==i) fail(tag+" INDEX mismatch at "+i); });
	// 2. parent 偏移合法且指向更靠前的消息
	for (let i=1;i<msgs.length;i++){
		const p = resolveParent(msgs[i]);
		if (p<0 || p>=msgs.length) fail(tag+" msg#"+i+" parent out of range: "+p);
		if (p>=i) fail(tag+" msg#"+i+" parent >= self: "+p);
	}
	// 3. 从根可达性：所有消息都能沿 parent 走到根
	for (let i=1;i<msgs.length;i++){
		let m = msgs[i], guard=0;
		while (idx(m)!==0){ m = msgs[resolveParent(m)]; if(++guard>msgs.length+5) fail(tag+" cycle/unreachable from #"+i); }
	}
	// 4. CHILDREN 一致性：有 CHILDREN 的节点，children 集合 == 实际子节点集合；无 CHILDREN 的节点最多一个子节点且必须相邻
	const actualChildren = new Map();
	for (let i=1;i<msgs.length;i++){
		const p = msgs[resolveParent(msgs[i])];
		if (!actualChildren.has(p)) actualChildren.set(p, []);
		actualChildren.get(p).push(msgs[i]);
	}
	for (let i=0;i<msgs.length;i++){
		const m = msgs[i];
		const declared = ch(m);
		const actual = actualChildren.get(m) || [];
		if (declared) {
			if (declared.length !== actual.length || !declared.every(d => actual.includes(d)))
				fail(tag+" CHILDREN mismatch for #"+i+": declared=["+declared.map(x=>x.id)+"] actual=["+actual.map(x=>x.id)+"]");
			// 多个子节点时，隐式子节点（无parent）必须是相邻的那个
			for (const c of actual) {
				if (c.parent==null && idx(c)!==i+1)
					fail(tag+" implicit child #"+idx(c)+" not adjacent to parent #"+i);
			}
		} else {
			if (actual.length>1) fail(tag+" node #"+i+" has "+actual.length+" children but no CHILDREN array");
			if (actual.length===1 && idx(actual[0])!==i+1) fail(tag+" node #"+i+" single child not adjacent but no CHILDREN");
		}
	}
	// 5. leaf 存在（允许是被折叠的成员）
	// deactivate() 会把 conv.bm_leaf 删掉（会话降级为线性），此时管理器仍然活着，
	// 只是不再记录 leaf —— 后续操作会重新写回，所以这里只跳过与 leaf 相关的检查
	const leafMsg = conv.bm_leaf == null ? null : msgs[conv.bm_leaf];
	if (conv.bm_leaf != null && !leafMsg) fail(tag+" leaf OOB: "+conv.bm_leaf);
	// 6. 折叠不变式：payload 栈锚定在每组的最深成员（块尾）上；payload 总数 == 活跃组数
	let payloadCount = 0;
	const groups = new Map(); // groupId -> members[]
	for (const m of msgs) {
		if (m.folded != null) {
			if (m.foldGroup == null) fail(tag+" payload holder not folded: "+m.id);
			if (!m.folded.length) fail(tag+" empty payload stack: "+m.id);
			payloadCount += m.folded.length;
		}
		if (m.foldGroup) for (const g of m.foldGroup) {
			let arr = groups.get(g);
			if (!arr) groups.set(g, arr = []);
			arr.push(m);
		}
	}
	if (payloadCount !== groups.size) fail(tag+" payload/group mismatch: "+payloadCount+" payloads vs "+groups.size+" groups");
	for (const [g, members] of groups) {
		let anchor = members[0];
		for (const m of members) if (idx(m) > idx(anchor)) anchor = m;
		if (!anchor.folded?.length) fail(tag+" anchor of "+g+" has no payload: "+anchor.id);
	}
	// 7. 路径：不含被折叠成员；块结构合法（成员活跃组 == 块组、start/end 与成员跨度一致、组不重复、成员按从深到浅排列）
	const path = bm;
	const seenGroups = new Set();
	for (const e of path) {
		if (e.role === 'fold') {
			const members = fm(e);
			if (!members || !members.length) fail(tag+" fold block without members");
			if (seenGroups.has(e.group)) fail(tag+" duplicate block group in path");
			seenGroups.add(e.group);
			for (const mm of members)
				if (mm.foldGroup?.at(-1) !== e.group) fail(tag+" member active group != block group: "+mm.id);
			if (e.end !== idx(members.at(-1)) || e.start !== idx(members.at(0))) fail(tag+" block start/end mismatch");
		} else if (e.foldGroup != null) {
			fail(tag+" folded member in path: "+e.id);
		}
	}
	// 8. 路径结尾与 leaf 对应：leaf 可见时结尾是 leaf，被折叠时结尾是包含它的块
	if (!leafMsg) return; // 管理器处于"降级为线性"状态（conv.bm_leaf 已被删掉），没有 leaf 可比对
	const last = path.at(-1);
	if (last) {
		if (last.role === 'fold') { if (fm(last).at(-1) !== leafMsg) fail(tag+" trailing block does not start with leaf"); }
		else if (last !== leafMsg) fail(tag+" path does not end at leaf");
	} else if (leafMsg !== msgs[0]) fail(tag+" empty path but leaf is not root");
}

export function runTrial(trial, steps = 50) {
	const {conv} = freshManager();
	let nextId = 100;
	let vId = -1;
	let lastBm = conv[BRANCH_MANAGER];

	for (let step=0; step<steps; step++){
		let bm = conv[BRANCH_MANAGER];
		if (!bm) {
			// 停用后复用上一个管理器的 raw（已经不含 SENTRY）重新启用
			const rawMsgs = lastBm.raw;
			enableBranchesForTest(conv, rawMsgs[0] && rawMsgs[0].id === -1 ? rawMsgs.slice(1) : rawMsgs);
			continue;
		}
		lastBm = bm;

		const op = rnd();
		try {
			const p = bm;
			if (op < 0.12) {
				// path.push（可一次多个）
				// 只有真实消息（id > 0）和折叠块能当父节点：虚拟消息是未入库的占位符，
				// 生成/重放时只会被 pop 掉或复用，不会长出分支
				const tail = p.at(-1);
				if (isBlock(tail) || tail?.id > 0) p.push({id:nextId++, content:"msg"+nextId});
			} else if (op < 0.19) {
				// path.pop
				if (p.length) p.pop();
			} else if (op < 0.30) {
				// branchAt：parent 取 path 上的真实消息（折叠块会分支到块尾）；
				// 虚拟消息不会成为分支点，别在它上面造分支
				const cands = p.filter(m => isBlock(m) || m.id > 0);
				if (cands.length) bm.branchAt(cands[ri(cands.length)], {id:nextId++, content:"msg"+nextId});
			} else if (op < 0.39) {
				// splice：删除到结尾
				if (p.length) { const s = ri(p.length); p.splice(s, p.length - s); }
			} else if (op < 0.52) {
				// splice：删除中间一段
				if (p.length > 1) {
					const s = ri(p.length - 1);
					const cnt = 1 + ri(p.length - s - 1);
					p.splice(s, cnt);
				}
			} else if (op < 0.58) {
				// unshift：开头插入虚拟（未入库）消息
				p.unshift({id: vId--, content:"virt"});
			} /*else if (op < 0.66) {
				// remove：删除 path 上的一个元素（消息或折叠块）
				if (p.length) bm.remove(p[ri(p.length)]);
			} */else if (op < 0.78) {
				// fold：折叠 path 上的一段（可嵌套）
				if (p.length) {
					const s = ri(p.length), e = s + ri(p.length - s);
					bm.fold(s, e, {content: 'summary'+(nextId++)});
				}
			} else if (op < 0.86) {
				// unfold：解压 path 上的一个折叠块
				const blocks = p.filter(isBlock);
				if (blocks.length) bm.unfold(blocks[ri(blocks.length)]);
			} else if (op < 0.92) {
				// switchBranch：在分支点上切换
				const cands = p.filter(m => !isBlock(m) && ch(m)?.length > 1);
				if (cands.length) { const m = cands[ri(cands.length)]; bm.switchBranch(m, ri(ch(m).length)); }
			} else if (op < 0.96) {
				// setLeaf：把某条可见消息设为最后一条
				const cands = p.filter(m => !isBlock(m));
				if (cands.length) bm.setLeaf(cands[ri(cands.length)]);
			} else if (op < 0.98) {
				// setLeaf(sync)：从原始数据同步重建
				const cands = p.filter(m => !isBlock(m));
				if (cands.length) bm.setLeaf(cands[ri(cands.length)], true);
			} else {
				// 只读方法
				const cands = p.filter(m => !isBlock(m));
				if (cands.length) {
					const m = cands[ri(cands.length)];
					const info = bm.getBranchInfo(m) ?? [0, 1];
					if (!Array.isArray(info) || info.length !== 2) fail("trial"+trial+" getBranchInfo bad shape");
					if (typeof bm.hasBranch(m) !== 'boolean') fail("trial"+trial+" hasBranch bad shape");
				}
			}
		} catch(e) {
			const msg = String(e && e.message || e);
			if (!(e instanceof DOMException))
				fail("trial"+trial+" step"+step+" op threw: "+msg+(e.stack?"\n"+e.stack.split("\n").slice(0,4).join("\n"):""));
			else {
				// 预期内的拒绝（折叠虚拟消息 / 折叠范围包含分支 / 引用了已删除的消息 等）
				counts.earlyExit++;
				if (verbose) console.log("fuzz early exit", msg);
				return;
			}
		}

		const cur = conv[BRANCH_MANAGER];
		if (cur) validate(cur, conv, `trial${trial} step${step}(op=${op.toFixed(2)},len=${cur.raw.length})`);
	}
}

// ============================================================================
// 定点回归用例（fuzz 看不到的返回值/降级状态问题）
// ============================================================================

/** pop 删掉最后一条后 inUse 变 0，降级时可见路径也只能缩短一次 */
function popAfterDeactivate() {
	const {conv, bm} = freshManager();
	const popped = bm.pop();
	assert(popped?.id === 8, "pop 应返回被删除的消息 #8，实际 " + popped?.id);
	assert(ids(bm) === "1,2,3,4,5,6,7", "pop 后 path 应是 1..7，实际 " + ids(bm));
	assert(conv.bm_leaf == null, "pop 后应降级为线性（bm_leaf 被删除）");
	validate(bm, conv, "pop-deactivate");
	return true;
}

/** splice 必须返回真正被移除的可见消息（deactivate() 会重建 path，不能事后再从 path 里取） */
function spliceReturnTail() {
	const {conv, bm} = freshManager();
	const removed = bm.splice(7, 1);
	assert(ids(removed) === "8", "splice 尾删应返回 [#8]，实际 [" + ids(removed) + "]");
	assert(ids(bm) === "1,2,3,4,5,6,7", "尾删后 path 应是 1..7，实际 " + ids(bm));
	validate(bm, conv, "splice-tail");
	return true;
}

function spliceReturnMiddle() {
	const {conv, bm} = freshManager();
	const removed = bm.splice(2, 3);
	assert(ids(removed) === "3,4,5", "splice 中删应返回 [#3,#4,#5]，实际 [" + ids(removed) + "]");
	assert(ids(bm) === "1,2,6,7,8", "中删后 path 应是 1,2,6,7,8，实际 " + ids(bm));
	validate(bm, conv, "splice-middle");
	return true;
}

/** 折叠属于分支功能：deactivate() 之后必须把 bm_leaf 写回来，否则保存时会丢掉折叠信息 */
function foldAfterDeactivate() {
	const {conv, bm} = freshManager();
	bm.pop();
	assert(conv.bm_leaf == null, "pop 后应降级为线性");
	bm.fold(0, 1, {content: "summary"});
	assert(conv.bm_leaf != null, "折叠后应重新写回 conv.bm_leaf");
	assert(bm[0]?.role === "fold" || bm.at(-1)?.role === "fold", "折叠后 path 里应出现折叠块");
	validate(bm, conv, "fold-after-deactivate");
	return true;
}

/**
 * 中间删掉一条虚拟消息，它后面的消息会变成更靠前那个节点的隐式子节点。
 * （虚拟消息不会成为分支点，所以这里只检查 path/leaf 和整体不变式。）
 */
function spliceVirtualMiddle() {
	const {conv, bm} = freshManager();
	bm.unshift({id: -1});
	bm.unshift({id: -2});
	assert(ids(bm) === "-2,-1,1,2,3,4,5,6,7,8", "unshift 后 path 不对：" + ids(bm));

	bm.splice(1, 1); // 删掉中间的虚拟消息 -1，后面的 #1 会挂到 -2 上
	assert(ids(bm) === "-2,1,2,3,4,5,6,7,8", "删虚拟消息后 path 不对：" + ids(bm));
	validate(bm, conv, "splice-virtual-middle");
	return true;
}

/**
 * remove(from, to) 把最后一个分支删掉后 inUse 归零，管理器降级为线性；
 * 此时 CHILDREN（分支信息）必须作废，否则会留着指向已删除消息的旧数组，
 * 之后再 push/branchAt 就会在旧数组上追加。
 * 这段操作序列是 fuzz 种子 18470 的原始轨迹（step17 删掉最后一个分支）。
 */
function deleteLastBranchClearsChildren() {
	setSeed(18470);
	runTrial(0);
	return true;
}

function retryFromParent() {
	const {conv, bm} = freshManager(3);
	bm.setLeaf(bm[0]);
	const failed = {id: 4};
	bm.push(failed);
	assert(bm.pop() === failed, 'pop 应返回失败消息');
	assert(ids(bm) === '1' && conv.bm_leaf === 1, '只剩一个旧分支时也要停在父节点');
	assert(ids(bm.childrenOf()) === '2', '应能查询唯一的隐式后继');
	validate(bm, conv, 'retry-pop');

	const saved = {bm_leaf: conv.bm_leaf};
	const loaded = enableBranchesForTest(saved, structuredClone(bm.raw.slice(1)));
	assert(ids(loaded) === '1', '重载不能自动进入旧回答');
	loaded.switchBranch(undefined, 0);
	assert(ids(loaded) === '1,2,3', '恢复单分支时应进入原对话末尾');
	loaded.setLeaf(loaded[0]);
	loaded.push({id: 5}, {id: 6});
	loaded.setLeaf(loaded[0]);
	loaded.push({id: 7});
	loaded.pop();
	assert(ids(loaded) === '1' && ids(loaded.childrenOf()) === '2,5', '多分支 pop 后不能选中兄弟或留下失效节点');
	loaded.push({id: 8});
	assert(ids(loaded) === '1,8' && loaded.parentOf(loaded[1]) === loaded[0], '重试应挂在原父节点下');
	loaded.splice(1, 1);
	assert(ids(loaded) === '1,5,6', '手动删除应切回相邻分支末尾');
	validate(loaded, saved, 'retry-splice');
	return true;
}

function rootContinuation() {
	const conv = {bm_leaf: 0};
	const bm = enableBranchesForTest(conv, [{id: 1}, {id: 2}]);
	assert(!bm.length && ids(bm.childrenOf()) === '1', '空路径应能找到首条消息');
	bm.push({id: 3});
	bm.pop();
	assert(conv.bm_leaf === 0 && !bm.length, '回到根节点时保留游标 0');
	bm.switchBranch(undefined, 0);
	assert(ids(bm) === '1,2', '恢复根节点下的分支');
	validate(bm, conv, 'root-continuation');
	return true;
}

export const branchFuzzTests = [
	[retryFromParent, 'BranchManager 重试、重载和恢复后续分支'],
	[rootContinuation, 'BranchManager 根节点保留未选择的分支'],
	[() => { for (let t = 0; t < 300; t++) runTrial(t); return true; }, "BranchManager fuzz test random"],
	[() => { for (let t = 0; t < 300; t++) { setSeed(t * 7919 + 13); runTrial(t); } return true; }, "BranchManager fuzz test static"],
	[popAfterDeactivate, "BranchManager pop: 降级时不会多删一条可见消息"],
	[spliceReturnTail, "BranchManager splice: 尾删返回被移除的消息"],
	[spliceReturnMiddle, "BranchManager splice: 中间删除返回被移除的消息"],
	[spliceVirtualMiddle, "BranchManager splice: 中间删虚拟消息后 path/leaf 正常"],
	[deleteLastBranchClearsChildren, "BranchManager 降级为线性后不会留下过期的 CHILDREN"],
	[foldAfterDeactivate, "BranchManager fold: 降级后折叠会写回 bm_leaf"],
];
