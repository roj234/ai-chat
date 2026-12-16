import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {writeStdin} from '../backend/routes/fs/process.js';

for (const finalChunk of [undefined, 'last']) {
	test(`WriteStdin closes the pipe ${finalChunk ? 'with final data' : 'without extra data'}`, {timeout: 10000}, async t => {
		const child = spawn(process.execPath, ['-e', "process.stdout.write(require('node:fs').readFileSync(0))"]);
		t.after(() => { if (child.exitCode === null) child.kill(); });
		const closed = once(child, 'close');
		let output = '';
		child.stdout.setEncoding('utf8').on('data', s => output += s);
		await assert.rejects(writeStdin(child.stdin), /content/);
		await assert.rejects(writeStdin(child.stdin, 'ignored', 'false'), /boolean/);
		await writeStdin(child.stdin, 'first\n');
		await writeStdin(child.stdin, finalChunk, true);
		await assert.rejects(writeStdin(child.stdin, 'late'), /closed/);
		assert.deepEqual(await closed, [0, null]);
		assert.equal(output, 'first\n' + (finalChunk ?? ''));
	});
}
