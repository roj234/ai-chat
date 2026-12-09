import test from 'node:test';
import assert from 'node:assert/strict';
import {createTextFileEditHelper, parseUnifiedHunk} from '../common/fs-common.js';

function fixture(text) {
	const writes = [];
	const helper = createTextFileEditHelper({
		absPath: path => path,
		mtime: () => 1,
		read: () => text,
		write: (_, content) => writes.push(content)
	});
	return {
		writes,
		edit: options => helper.edit({path: 'sample', ...options}),
		diff: diff => helper.patch({path: 'sample', changes: parseUnifiedHunk(diff)}),
		patch: (...pairs) => helper.patch({path: 'sample', changes: pairs.map(([oldText, newText]) => ({oldText, newText}))})
	};
}

test('Patch uses both neighbors to locate repeated text in original coordinates', async () => {
	const {patch, writes} = fixture('x\na\nx\nb\nx');
	await patch(['a', 'A\nA'], ['x', 'X'], ['b', 'B']);
	assert.deepEqual(writes, ['x\nA\nA\nX\nB\nx']);
});

test('Patch can resolve repeated overlapping candidates without unique anchors', async () => {
	const {patch, writes} = fixture('x\nx\nx\nx');
	await patch(['x\nx', 'first'], ['x\nx', 'second']);
	assert.deepEqual(writes, ['first\nsecond']);
});

test('Patch retains the selected candidate indentation', async () => {
	const {patch, writes} = fixture('  x\na\n    x');
	await patch(['a', 'A'], ['x', 'y']);
	assert.deepEqual(writes, ['  x\nA\n    y']);
});

test('Patch reports only feasible matches and never writes on ambiguity or conflict', async () => {
	const {patch, writes} = fixture('x\na\nx\nx');
	await assert.rejects(patch(['a', 'A'], ['x', 'X']), /#2 is ambiguous: 2 matches at line\(s\) 3, 4/);
	await assert.rejects(patch(['x', 'X'], ['x\na', 'A']), /#2 .*conflict/i);
	await assert.rejects(patch(['a', 'A'], ['missing', 'M']), /not found/);
	assert.deepEqual(writes, []);
});

test('Patch rejects overlap without writing', async () => {
	const {patch, writes} = fixture('a\nb');
	await assert.rejects(patch(['b', 'B'], ['a\nb', 'AB']), /overlaps/);
	assert.deepEqual(writes, []);
});

test('Patch accepts unique hunks in reverse order', async () => {
	const {patch, writes} = fixture('a\nb');
	await patch(['b', 'B'], ['a', 'A']);
	assert.deepEqual(writes, ['A\nB']);
});

test('Patch distinguishes deletion from an explicit empty line', async () => {
	for (const [text, diff, expected] of [
		['a\nb\nc\n', '@@\n-b', 'a\nc\n'],
		['a\nb\nc\n', '@@\n-b\n+', 'a\n\nc\n'],
		['a\n\nc\n', '@@\n-', 'a\nc\n'],
		['a\n\nc\n', '@@\n-\n+b', 'a\nb\nc\n'],
		['a\nb\n', '@@\n-b', 'a\n'],
		['a', '@@\n-a', '']
	]) {
		const f = fixture(text);
		await f.diff(diff);
		assert.deepEqual(f.writes, [expected]);
	}
});

test('Patch rebases indentation after leading blank context, keeping that context required', async () => {
	const f = fixture('  x\n\n  x\n');
	await f.diff('@@\n \n-x\n+y');
	assert.deepEqual(f.writes, ['  x\n\n  y\n']);
	await assert.rejects(fixture('a\n').diff('@@\n-'), /not found/);
});

test('Patch uses surrounding context without modifying it', async () => {
	const f = fixture('class A {\nget()\nx\nclass B {\nx\nget()\nx\nend\nx');
	await f.diff('@@\n get()\n-x\n+y\n end');
	assert.deepEqual(f.writes, ['class A {\nget()\nx\nclass B {\nx\nget()\ny\nend\nx']);
});

test('Patch ignores numeric ranges and section labels even on ambiguous matches', async () => {
	const f = fixture('foo extra\nx\n  foo  \nx');
	const diff = '@@ -4,1 +4,1 @@ foo\n-x\n+y';
	assert.deepEqual(parseUnifiedHunk(diff), parseUnifiedHunk('@@\n-x\n+y'));
	await assert.rejects(f.diff(diff), /ambiguous/);
	assert.deepEqual(f.writes, []);
});

test('Patch rejects empty and context-only patches without writing', async () => {
	const f = fixture('foo');
	await assert.rejects(f.diff('@@'), /no effective changes/);
	await assert.rejects(f.diff('@@\n foo'), /no effective changes/);
	assert.deepEqual(f.writes, []);
});

test('File service Edit never widens a requested range', async () => {
	const f = fixture('outside\ninside');
	const edit = {oldText: 'outside', newText: 'changed'};
	await assert.rejects(f.edit({...edit, startLine: 2}), /not found/);
	await assert.rejects(f.edit({...edit, startLine: 0}), /Invalid Edit/);
	await f.edit({...edit, endLine: 1});
	assert.deepEqual(f.writes, ['changed\ninside']);
});
