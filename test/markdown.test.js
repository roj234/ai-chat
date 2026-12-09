import {testRunner} from './index.js';
import {highlight} from '../src/markdown/highlight.js';

testRunner.push(() => {
	const code = Array.from({length: 200}, (_, i) => `line ${i}`).join('\n');
	const node = document.createElement('code');
	highlight(code, '', node, true, {});
	return node._value === code;
}, '未指定语言的虚拟代码块保留完整源码');
