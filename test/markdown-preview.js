import '/vendor/normalize.css';
import '/vendor/remixicon/remixicon.css';
import '../src/main.css';
import {$state, $update} from 'unconscious';
import {copyCodeEventHandler, createMarkdownWidget} from '../src/markdown/markdown.js';

const source = document.querySelector('#source');
const preview = document.querySelector('#preview');
const status = document.querySelector('#status');
const error = document.querySelector('#error');
const play = document.querySelector('#play');
const chunk = document.querySelector('#chunk');
const pause = document.querySelector('#pause');
const step = document.querySelector('#step');
const back = document.querySelector('#back');
const forward = document.querySelector('#forward');
let timer = null;
let stream = null;

function cancelTick() {
	clearTimeout(timer);
	timer = null;
}

function controls() {
	const empty = !source.value;
	const done = stream && stream.pos === stream.chars.length;
	play.disabled = empty;
	play.textContent = stream && !done ? '停止并显示全文' : '模拟流式输出';
	chunk.disabled = !!stream && !done;
	pause.disabled = !stream || done;
	pause.textContent = stream && !done && timer === null ? '继续' : '暂停';
	back.disabled = empty || stream?.pos === 0;
	forward.disabled = empty || !!done;
	if (stream) {
		const mode = done ? '已到末尾（流未关闭）' : timer === null ? '已暂停' : '流式输出';
		status.textContent = mode + ' ' + stream.pos + ' / ' + stream.chars.length;
	}
}

function fail(e) {
	cancelTick();
	stream = null;
	controls();
	status.textContent = '渲染失败';
	error.textContent = String(e);
	error.hidden = false;
	console.error(e);
}

// 到达末尾仍保持流开放，否则组件会调用 end() 并取消监听，无法继续步退。
const signal = $state(1);
let text = '';
preview.append(createMarkdownWidget(() => text, {signal}));

function show(prefix) {
	error.hidden = true;
	text = prefix;
	$update(signal);
	controls();
}

function render() {
	cancelTick();
	stream = null;
	status.textContent = '实时预览';
	show(source.value);
}

function move(delta, autoplay = false) {
	cancelTick();
	try {
		if (!stream) {
			const chars = Array.from(source.value);
			stream = {chars, pos: delta < 0 ? chars.length : 0};
		}
		const {chars, pos} = stream;
		const target = Math.max(0, Math.min(chars.length, pos + delta));
		stream.pos = target;
		if (autoplay && target < chars.length) timer = setTimeout(tick, 50);
		const prefix = target < pos ? chars.slice(0, target).join('') :
			(pos ? text : '') + chars.slice(pos, target).join('');
		show(prefix);
	} catch (e) {
		fail(e);
	}
}

function tick() {
	move(Number(chunk.value), true);
}

function manual(direction) {
	if (step.reportValidity()) move(direction * step.valueAsNumber);
}

preview.addEventListener('click', copyCodeEventHandler);
source.oninput = render;
play.onclick = () => {
	if (stream && stream.pos < stream.chars.length) return render();
	stream = null;
	tick();
};
pause.onclick = () => {
	if (timer === null) return tick();
	cancelTick();
	controls();
};
back.onclick = () => manual(-1);
forward.onclick = () => manual(1);
document.querySelector('#reset').onclick = () => {
	source.value = source.defaultValue;
	render();
};
document.querySelector('#clear').onclick = () => {
	source.value = '';
	render();
	source.focus();
};
render();
