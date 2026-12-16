import test from 'node:test';
import assert from 'node:assert/strict';
import {prettyError} from '../src/utils/pretty-error.ts';

const worker = 'http://localhost:5173/@fs/D:/work/@roj234/workerbox/worker/sandbox.js';
function stack(...frames) {
	const error = new Error('probe');
	error.stack = ['Error: probe', ...frames.map(f => '    at ' + f)].join('\n');
	return error;
}
const generated = (name, line) => `${name} (eval at createFunction (${worker}:29:32), <anonymous>:${line}:9)`;
const tail = [`loadModule (${worker}:228:17)`, `Object._eval [as eval] (${worker}:215:18)`, `async ${worker}:279:51`];

test('prettyError keeps aliases, nested eval locations, columns and bare async frames', () => {
	const err = stack(generated('f', 4), ...tail, 'new Foo (D:\\my code\\foo.js:10:2)', 'file:///src/a.js?t=12:4:5');
	assert.equal(prettyError(err), `Error: probe
    at f (eval at createFunction (sandbox.js:29:32), <anonymous>:4:9)
    at loadModule (sandbox.js:228:17)
    at Object._eval [as eval] (sandbox.js:215:18)
    at async sandbox.js:279:51
    at new Foo (foo.js:10:2)
    at a.js:4:5`);
});

test('prettyError preserves stackless and multiline messages and Firefox frames', () => {
	const err = new Error('one\ntwo');
	err.stack = undefined;
	assert.equal(prettyError(err), 'Error: one\ntwo');
	err.stack = 'foo@https://host/a.js:1:2';
	assert.equal(prettyError(err), 'Error: one\ntwo\nfoo@a.js:1:2');
	assert.equal(prettyError(undefined), 'undefined');
	assert.equal(prettyError('bad input'), 'bad input');
});
