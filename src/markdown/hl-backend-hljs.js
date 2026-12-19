import hljs from "/vendor/hljs/core.js";


import json5 from "./hl-backend-json5.js";

hljs.registerLanguage('json5', json5);

export {hljs};
export const hl_getLanguage = hljs.getLanguage;
export const hl_stream = (text, language, returnTokens = true) => hljs.highlight(text, { language, ignoreIllegals: true, _returnTokens: returnTokens });

// 返回可提交的行（含最后一行的稳定前缀）和仍需重算的尾部。
export const hl_legacy_split = (code, language) => {
	const gen = hl_stream(code, language);

	let result;
	do {
		result = gen.next();
	} while (!result.done);

	const {value: rows, _stableLines: line = 0} = result.value;

	// SAFE_MODE 出错时返回的是转义后的 HTML，而非 token。
	if (!Array.isArray(rows)) return {length: 0, stable: [], pending: code.split('\n').map(text => [{text}])};

	let length = 0;
	const breaks = /\r\n?|\n/g;
	for (let i = 0; i < line; i++) {
		breaks.exec(code);
		length = breaks.lastIndex;
	}

	const stable = rows.splice(0, line);
	if (line) stable.push([]);
	return {length, stable, pending: rows};
};
