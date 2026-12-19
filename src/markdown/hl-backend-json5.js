/*
Language: JSON5-like
Description: 类似 JSON 但支持裸键、数字键、反引号字符串的格式。
*/

import {escapeHtmlText} from '@roj234/shared/strings';
import {debugSymbol} from "@roj234/shared";

const literals = /^(?:true|false|null|[+-]?(?:Infinity|NaN))$/;
const word = /[\p{L}\p{M}\p{N}_$\u200c\u200d]/u;
const digit = /[0-9]/;

/**
 * 同步、无损的 JSON5-like 高亮器，不校验语法。相邻同类片段不保证合并。
 * @param {{token(text: string, type?: string): void, line(eol: string): void}} renderer
 */
export function createJson5Highlighter(renderer) {
	const stack = [];
	let key = false, state = '', quote, style, escapeDigits = 0;
	let pending = '', cr = false, ended = false;
	const emit = (text, type) => { if (text) renderer.token(text, type); };

	function finishWord() {
		emit(pending, literals.test(pending) ? 'literal' : undefined);
		pending = '';
	}

	function newline(eol) {
		if (state === 'word') finishWord();
		if (state === 'sign') { emit(pending, 'number'); pending = ''; }
		if (state === 'slash') emit('/');
		if (state === 'star') state = 'block';
		else if (state === 'escape') state = 'string';
		else if (state !== 'string' && state !== 'block') state = '';
		renderer.line(eol);
	}

	function write(chunk) {
		if (ended) throw new Error('Cannot write after end()');
		if (!chunk.length) return;
		let i = 0;
		if (cr) {
			cr = false;
			if (chunk[0] === '\n') i++;
			newline(i ? '\r\n' : '\r');
		}
		// 每批合并连续同色字符，不缓存整条字符串或注释。
		let start = i, type;
		const flush = () => {
			if (i > start) emit(chunk.slice(start, i), type);
			start = i;
		};
		const take = next => {
			if (next !== type) { flush(); type = next; }
			i++;
		};
		while (i < chunk.length) {
			const c = chunk[i];
			if (c === '\n' || c === '\r') {
				flush();
				i++;
				if (c === '\r' && i === chunk.length) cr = true;
				else {
					if (c === '\r' && chunk[i] === '\n') i++;
					newline(chunk.slice(start, i));
				}
				start = i;
				continue;
			}
			switch (state) {
				case 'string':
					if (c === '\\') {
						take('escape'); state = 'escape'; escapeDigits = -1;
					} else {
						take(style);
						if (c === quote) state = '';
					}
					continue;
				case 'escape':
					if (escapeDigits < 0) {
						take('escape');
						escapeDigits = c === 'u' ? 4 : c === 'x' ? 2 : 0;
					} else if (/[\da-f]/i.test(c)) {
						take('escape'); escapeDigits--;
					} else escapeDigits = 0;
					if (!escapeDigits) state = 'string';
					continue;
				case 'slash':
					if (c === '/' || c === '*') {
						emit('/', 'comment'); take('comment');
						state = c === '/' ? 'line' : 'block';
					} else { emit('/'); state = ''; }
					continue;
				case 'line': take('comment'); continue;
				case 'block': case 'star':
					take('comment');
					state = state === 'star' && c === '/' ? '' : c === '*' ? 'star' : 'block';
					continue;
				case 'word':
					if (word.test(c)) {
						pending += c; start = ++i;
						if (pending.length > 9) { finishWord(); state = 'plain'; }
					} else { finishWord(); state = ''; }
					continue;
				case 'plain': case 'key':
					if (word.test(c)) take(state === 'key' ? 'attr' : undefined);
					else state = '';
					continue;
				case 'sign':
					if (c === 'I' || c === 'N') { state = 'word'; continue; }
					emit(pending, 'number'); pending = ''; state = '';
					continue;
				case 'zero': case 'integer': case 'fraction': case 'exponent': case 'digits': case 'hex':
					if (state === 'zero' && /[xX]/.test(c)) state = 'hex';
					else if (state === 'hex' ? /[\da-f]/i.test(c) : digit.test(c)) {
						if (state === 'zero') state = 'integer';
						if (state === 'exponent') state = 'digits';
					} else if (c === '.' && (state === 'zero' || state === 'integer')) state = 'fraction';
					else if (/[eE]/.test(c) && ['zero','integer','fraction'].includes(state)) state = 'exponent';
					else if (state === 'exponent' && /[+-]/.test(c)) state = 'digits';
					else { state = ''; continue; }
					take(style);
					continue;
			}
			if (c === '/' || c === '+' || c === '-') {
				flush(); start = ++i;
				if (c === '/') state = 'slash';
				else { pending = c; state = 'sign'; }
			} else if (c === '"' || c === "'" || c === '`') {
				quote = c; state = 'string'; take(style = key ? 'attr' : 'string');
			} else if ('{}[],:'.includes(c)) {
				if (c === '{' || c === '[') stack.push(c);
				if (c === '}' || c === ']') stack.pop();
				key = c === '{' || (c === ',' && stack.at(-1) === '{');
				take('punctuation');
			} else if (digit.test(c) || c === '.') {
				state = c === '0' ? 'zero' : c === '.' ? 'fraction' : 'integer';
				take(style = key ? 'attr' : 'number');
			} else if (word.test(c)) {
				flush(); state = key ? 'key' : 'word';
			} else take();
		}
		flush();
	}

	return {write, get pending() {
			return ended ? '' : (state === 'slash' ? '/' : pending) + (cr ? '\r' : '');
		}, end() {
			if (ended) return;
			ended = true;
			if (cr) newline('\r');
			else if (state === 'slash') emit('/');
			else if (state === 'word') finishWord();
			else if (state === 'sign') emit(pending, 'number');
		}};
}

export const isJsonLanguage = name => /^(?:json|json5|jsonc|jsonl)$/i.test(name);

export function highlightJson5(code) {
	let html = '';
	const parser = createJson5Highlighter({
		token(text, type) {
			const value = escapeHtmlText(text);
			html += type ? `<span class="hljs-${type}">${value}</span>` : value;
		},
		line(eol) { html += eol; }
	});
	parser.write(code);
	parser.end();
	return html;
}

// 和 lightAsync 的生成器协议一致，长输入可以在两批之间取消。
export function* json5Rows(code) {
	let row = [];
	const rows = [row];
	const parser = createJson5Highlighter({
		token(text, type) {
			const className = type && 'hljs-' + type;
			const last = row.at(-1);
			if (last && last.className === className) last.text += text;
			else row.push({text, className});
		},
		line() { rows.push(row = []); }
	});
	for (let i = 0; i < code.length; i += 16384) {
		parser.write(code.slice(i, i + 16384));
		if (i + 16384 < code.length) yield;
	}
	parser.end();
	return {value: rows};
}

const sym = debugSymbol("Json5Tokenizer");
const streams = new WeakMap();

const createStream = (node) => {
	node.replaceChildren();
	let last, lastType;
	const parser = createJson5Highlighter({
		token(text, type) {
			if (last && lastType === type) return last.appendData(text);
			lastType = type;
			last = new Text(text);
			if (!type) node.append(last);
			else {
				// for test
				const span = document.createElement('span');
				span.className = 'hljs-'+type;
				span.append(last);
				node.append(span);
			}
		},
		line(eol) { this.token(eol); }
	});
	return {parser, pos: 0, preview: new Text('')};
};

// 上层传入累积快照。词法上还不能提交的短前缀也要立即可见。
export const renderJson5 = (node, code, finished) => {
	// 长代码交给现有虚拟列表，避免先构建完整 DOM 再替换。
	if (finished && code.split('\n', 51).length > 50) {
		delete streams[sym];
		return false;
	}

	const stream = node[sym] ??= createStream(node);
	const {parser, preview} = stream;

	preview.remove();

	parser.write(code.slice(stream.pos));
	stream.pos = code.length;

	if (finished) {
		parser.end();
		delete streams[sym];
	} else {
		if (parser.pending) {
			preview.data = parser.pending;
			node.append(preview);
		}
	}
	return true;
};

/**
 *
 * @param {import("highlight.js").HLJSApi} hljs
 * @return {import("highlight.js").Language}
 */
export default function json5(hljs) {
	return {
		name: 'json5',
		aliases: ['json', 'jsonc', 'jsonl'],
		__emitTokens(code, emitter) {
			const parser = createJson5Highlighter({
				token(text, type) {
					if (type) emitter.startScope(type);
					emitter.addText(text);
					if (type) emitter.endScope();
				},
				line(eol) { emitter.addText(eol); }
			});
			parser.write(code);
			parser.end();
		}
	};
}