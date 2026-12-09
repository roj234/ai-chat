import hljs from '../../vendor/hljs/core.js';

// 返回可提交的行（含最后一行的稳定前缀）和仍需重算的尾部。
export function highlightStream(code, language) {
	const gen = hljs.highlight(code, {language, ignoreIllegals: true, _returnTokens: true});
	let result;
	do result = gen.next(); while (!result.done);
	const {value: rows, _stableLines: line = 0} = result.value;
	// SAFE_MODE 出错时返回的是转义后的 HTML，而非 token。
	if (!Array.isArray(rows)) return {length: 0, stable: [], pending: code.split('\n').map(text => [{text}])};

	let length = 0;
	const breaks = /\r\n?|\n/g;
	for (let i = 0; i < line; i++) {
		breaks.exec(code);
		length = breaks.lastIndex;
	}

	// JSON 键需要等到冒号才能确定类型，字符串内的标点也不能作为断点。
	const tail = rows[line];
	const cut = language === 'json' ? tail.findLastIndex(token =>
		token.className === 'hljs-punctuation' && /[{}[\],:]$/.test(token.text)
	) + 1 : 0;
	const stable = rows.splice(0, line);
	const prefix = tail.splice(0, cut);
	for (const token of prefix) length += token.text.length;
	if (length) stable.push(prefix);
	return {length, stable, pending: rows};
}
