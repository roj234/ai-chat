import {createAsyncQueue} from "./pure-utils.js";
import {LRUCache} from "@roj234/lru-cache";
import {SHA256} from "unconscious/common/SHA256.js";

// ────────────────────────────────── Grep and TextFileEditHelper ──────────────────────────

// ============ 解析器：Unified Diff Hunk → oldText/newText ============
export function parseUnifiedHunk(text) {
	const lines = String(text == null ? "" : text).split(/\r?\n/);
	const hunks = [];
	let cur = null;
	const close = () => {
		if (cur && (cur.old.length || cur.new.length)) hunks.push(cur);
		cur = null;
	};

	for (const raw of lines) {
		if (/^@@/.test(raw)) {                 // hunk 表头：行号只是提示，不校验
			close();
			//const anchor = raw.slice(2).replace(/^\s*-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s*@@/, '').trim();
			//if (anchor) hunks.push({anchor});
			cur = { old: [], new: [] };
			continue;
		}
		if (raw.startsWith("\\")) continue;    // “\ No newline at end of file”
		if (/^---\s/.test(raw) || /^\+\+\+\s/.test(raw)) continue; // 补丁文件头，忽略

		if (cur == null) {
			if (/^[ +-]/.test(raw)) cur = { old: [], new: [] };
			else continue;
		}

		const body = raw.length > 0 ? raw.slice(1) : "";
		if (raw.startsWith(" "))      { cur.old.push(body); cur.new.push(body); }        // 锚点：两边共有
		else if (raw.startsWith("-")) { cur.old.push(body); }                            // 删除
		else if (raw.startsWith("+")) { cur.new.push(body); }                            // 插入
		else { close(); }                                                               // 非法行，结束 hunk
	}
	close();
	// Joining [] and [''] gives the same string. Preserve explicit blank lines.
	return hunks.map(h => ({
		oldText: h.old.join("\n"), newText: h.new.join("\n"),
		oldBlank: h.old.length === 1 && h.old[0] === '',
		newBlank: h.new.length === 1 && h.new[0] === ''
	}));
}

const FOOTER_RE = /\n\[Read: (?:lines (\d+)-(\d+)|0 lines) of (\d+)(?:; (.+))?]$/g;

// Parse only the final tool-generated suffix, never a marker inside the file.
export function parseReadFooter(output) {
	const pos = output.lastIndexOf('\x03');
	if (pos < 0) return;

	FOOTER_RE.lastIndex = pos + 1;
	const match = FOOTER_RE.exec(output);
	if (!match) return;

	return {content: output.slice(0, pos), first: Number(match[1] || 0), last: Number(match[2] || 0), total: Number(match[3]), warning: match[4]};
}

export const GREP_MAX_COLUMNS = 180;
const BINARY_EXT = /\.(?:dll|exe|so|jpe?g|png|bmp|gif|mp4|mov|m4v|fla|flv|mp3|ogg|flac|wav|zip|7z|rar|gz|zstd?|img|iso|wim|esd|xlsx?|docx?|pptx?|epub)$/i;

/**
 * @param {string} pattern
 * @return {RegExp}
 */
export function compileGrepPattern(pattern) {
	let flag = 'ug';
	const FETCH_PATTERN = /^\(\?([a-z]+)\)/;
	const exec = FETCH_PATTERN.exec(pattern);
	if (exec) {
		flag = exec[1];
		if (!/^[iusm]+$/.test(flag)) throw 'Unrecognized flag ' + flag;
		flag += 'g';
		pattern = pattern.slice(flag.length + 2);
	}
	try {
		return new RegExp(pattern, flag);
	} catch (e) {
		if (flag === 'ug') {
			return new RegExp(pattern, 'g');
		}
		throw e;
	}
}

/**
 *
 * @param {{
 *     list: Function,
 *     absPath: function(string, any): string,
 *     read: (function(string, any): Promise<string>),
 *     write: (function(string, string, any): Promise<void>),
 *     mtime: (function(string, any): Promise<number>),
 * }} fs
 */
export function createTextFileEditHelper(fs) {
	/**
	 * @type {Map<string, string[]>}
	 */
	const cache = new LRUCache(254);

	const readLines = async (path, ctx) => {
		const absPath = fs.absPath(path, ctx);

		let cached = cache.get(absPath);
		const mtime = await fs.mtime(absPath, ctx);
		if (cached && Math.abs(mtime - cached.mtime) < 100) {
			cached.mtime = mtime;
			return cached;
		}

		const str = await fs.read(absPath, ctx);
		const lines = str.split(/\r?\n/);
		lines.mtime = mtime;
		cache.set(absPath, lines);
		return lines;
	};

	const leadingWhitespace = line => /^\s*/.exec(line)[0];

	const formatLineRanges = (matches, lengths, limit = 8) => {
		const ranges = matches.slice(0, limit).map((start, i) => {
			const length = Array.isArray(lengths) ? lengths[i] : lengths;
			return length > 1 ? `${start + 1}-${start + length}` : `${start + 1}`;
		});
		return ranges.join(', ') + (matches.length > limit ? `, … (${matches.length} total)` : '');
	};

	const findLineBlockMatches = (lines, searchLines) => {
		const matches = [];
		const n = searchLines.length;
		let from = 0;

		while (from + n <= lines.length) {
			const index = lines.indexOf(searchLines[0], from);
			if (index < 0) break;
			let matched = true;
			for (let i = 1; i < n; i++) {
				if (lines[index + i] !== searchLines[i]) {
					matched = false;
					break;
				}
			}
			if (matched) matches.push(index);
			from = index + 1;
		}
		return matches;
	};

	const findStringMatchLines = (content, search, lineOffset = 0) => {
		const result = [];
		let index = -1;
		while ((index = content.indexOf(search, index + 1)) !== -1) {
			let line = lineOffset + 1;
			for (let i = 0; i < index; i++) if (content.charCodeAt(i) === 10) line++;
			result.push(line - 1); // formatLineRanges expects zero-based positions
		}
		return result;
	};

	/**
	 * Models sometimes copy a block with the right relative indentation but a
	 * wrong base indentation. Rebase both search and replacement to each file
	 * candidate; the caller still requires the resulting match to be unique.
	 */
	const findReindentedMatches = (lines, searchLines, replaceLines) => {
		const anchor = searchLines.findIndex(line => line.trim());
		if (anchor < 0) return { matches: [], reason: 'the search contains only whitespace' };
		const first = searchLines[anchor];
		const baseIndent = leadingWhitespace(first);
		const firstBody = first.slice(baseIndent.length);

		const firstCandidates = [];
		for (let i = anchor; i < lines.length; i++) {
			if (lines[i].trimStart() === firstBody) firstCandidates.push(i - anchor);
		}

		const matches = [];
		for (const index of firstCandidates) {
			const targetIndent = leadingWhitespace(lines[index + anchor]);
			const rebase = sourceLines => sourceLines.map(line => {
				if (!line.trim()) return line;
				const indent = leadingWhitespace(line);
				const body = line.slice(indent.length);
				const delta = indent.length - baseIndent.length;
				if (delta >= 0) return targetIndent + indent.slice(baseIndent.length) + body;
				return targetIndent.slice(0, Math.max(0, targetIndent.length + delta)) + body;
			});
			const rebasedSearch = rebase(searchLines);
			let matched = index + rebasedSearch.length <= lines.length;
			for (let i = 0; matched && i < rebasedSearch.length; i++) matched = lines[index + i] === rebasedSearch[i];
			if (matched) matches.push({ index, searchLines: rebasedSearch, replaceLines: rebase(replaceLines) });
		}

		return {
			matches,
			firstCandidates,
			reason: firstCandidates.length ? 'candidate first lines were found, but their following lines did not match after indentation rebasing' : 'no line has the same first-line text after removing leading whitespace'
		};
	};

	const read = async ({ path, offset, limit, maxChars = 50000, format = 'raw', noTruncate }, ctx) => {
		const lines = await readLines(path, ctx);
		const lineCount = lines.length;
		if (offset === 0) throw new Error("Offset must be non-zero");

		const first = offset < 0 ? Math.max(0, lineCount + offset) : (offset ?? 1) - 1;
		const last = limit == null ? lineCount : Math.min(first + limit, lineCount);
		const respLines = [];

		const result = (warning = '') => {
			const range = respLines.length ? `lines ${first + 1}-${first + respLines.length}` : '0 lines';
			return respLines.join('\n') + `\x03\n[Read: ${range} of ${lineCount}${warning ? '; ' + warning : ''}]`;
		};

		if (first >= lineCount) return result(`offset ${offset} out of range`);

		if (format === 'frontmatter') {
			let end;
			return lines[0] === '---' && (end = lines.indexOf('---', 1)) > 0 ? lines.slice(0, end+1).join('\n') : '';
		}

		if (noTruncate) return lines.slice(first, last).join('\n');

		for (let i = first; i < last; i++) {
			const line = lines[i];
			if (maxChars < line.length) {
				return result(`truncated by maxChars at line ${i + 1} (${line.length} chars)`);
			}
			maxChars -= line.length;

			let text;
			switch (format) {
				case 'raw':     text = line; break;
				default:        text = (i + 1) + '\x1F' + line; break; // UnitSep
			}
			respLines.push(text);
		}

		return result();
	};

	const patch = async ({path, changes}, ctx) => {
		const lines = await readLines(path, ctx);
		const hunks = [];
		const errors = [];

		for (let i = 0; i < changes.length; i++) {
			const {oldText, newText, oldBlank = false, newBlank = false} = changes[i];
			if (oldText === newText && oldBlank === newBlank) continue;
			if (!oldText && !oldBlank) {
				errors.push(`Hunk #${i + 1} is invalid: search is empty.`);
				continue;
			}

			const oldLines = oldText.split('\n');
			const newLines = newText === '' && !newBlank ? [] : newText.split('\n');
			const length = oldLines.length;
			let matches = findLineBlockMatches(lines, oldLines);
			// A trailing newline creates a split sentinel, not a standalone blank line.
			if (lines.at(-1) === '' && matches.at(-1) + length === lines.length) matches.pop();
			let reindent;
			if (!matches.length) {
				reindent = findReindentedMatches(lines, oldLines, newLines);
				if (lines.at(-1) === '' && reindent.matches.at(-1)?.index + length === lines.length) reindent.matches.pop();
				matches = reindent.matches.map(match => match.index);
			}
			if (!matches.length) {
				let info = '';
				if (reindent.reason) {
					info += `\nAutomatic reindent failed because ${reindent.reason}`;
				}
				if (reindent.firstCandidates?.length) {
					info += `\nIndentation-insensitive candidate(s): ${formatLineRanges(reindent.firstCandidates, 1)}.`;
				}

				errors.push(`Hunk #${i + 1} was not found.${info}`);
				continue;
			}

			hunks.push({ id: i + 1, length, matches, newLines, reindent, choice: 0 });
		}

		if (errors.length) throw errors.join('\n\n') + '\n\nNo changes were written.';
		if (!hunks.length) throw 'Patch has no effective changes. No changes were written.';

		// 只有重复匹配才需要用输入顺序消歧；唯一匹配在下方按文件位置排序并检查重叠。
		if (hunks.some(h => h.matches.length > 1)) {
			let end = 0;
			for (const h of hunks) {
				h.choice = h.matches.findIndex(start => start >= end);
				if (h.choice < 0)
					throw `Hunk #${h.id} conflicts with earlier hunks: no non-overlapping match in input order.\n\nNo changes were written.`;
				end = h.matches[h.choice] + h.length;
			}

			let next = lines.length;
			for (let i = hunks.length - 1; i >= 0; i--) {
				const h = hunks[i];
				const last = h.matches.findLastIndex(start => start + h.length <= next);
				next = h.matches[last];
				if (last !== h.choice) {
					const candidates = h.matches.slice(h.choice, last + 1);
					errors.unshift(`Hunk #${h.id} is ambiguous: ${candidates.length} matches${h.reindent ? ' after automatic reindent' : ''} at line(s) ${formatLineRanges(candidates, h.length)}.`);
				}
			}
			if (errors.length) throw errors.join('\n\n') + '\n\nNo changes were written.';
		} else {
			hunks.sort((a, b) => a.matches[0] - b.matches[0]);
			for (let i = 1; i < hunks.length; i++) {
				const prev = hunks[i - 1], cur = hunks[i];
				const prevStart = prev.matches[0], curStart = cur.matches[0];
				const prevEnd = prevStart + prev.length;
				if (curStart < prevEnd)
					throw `Hunk #${cur.id} [${curStart + 1}-${curStart + cur.length}] overlaps with hunk #${prev.id} [${prevStart + 1}-${prevEnd}].\n\nNo changes were written.`;
			}
		}

		const patches = hunks.map(h => {
			const start = h.matches[h.choice];
			return [start, start + h.length, h.reindent?.matches[h.choice].replaceLines ?? h.newLines];
		});

		const newLines = [];
		let lastIndex = 0;
		let msg = 'Success.';

		for (let i = 0; i < patches.length; i++) {
			const [ start, end, replaceLines ] = patches[i];
			newLines.push(...lines.slice(lastIndex, start));

			const startLine = newLines.length + 1;
			const endLine = startLine + Math.max(0, replaceLines.length - 1);
			msg += `\nchangedRange: ${startLine}-${endLine}`;

			newLines.push(...replaceLines);
			lastIndex = end;
		}
		newLines.push(...lines.slice(lastIndex));

		const absPath = fs.absPath(path, ctx);
		await fs.write(absPath, newLines.join('\n'), ctx);

		if (!newLines.length) newLines.push('');
		newLines.mtime = Date.now();
		cache.set(absPath, newLines);

		const delta = newLines.length - lines.length;
		return msg+`
totalLines: ${newLines.length} (${delta >= 0 ? '+': ''}${delta})`;
	};

	const countLines = (content) => {
		const end = content.length;

		let count = 1;
		let index = content.indexOf('\n');

		while (index !== -1 && index < end) {
			count++;
			index = content.indexOf('\n', index + 1);
		}

		return count;
	};

	const edit = async ({ path, oldText, newText, replaceAll, startLine, endLine }, ctx) => {
		if (oldText === newText) throw ('"oldText" cannot equals to "newText"');
		if (!oldText) throw '"oldText" is empty';

		const lines = await readLines(path, ctx);
		const actualStart = (startLine ?? 1) - 1;
		const actualEnd = endLine ?? lines.length;
		if (!Number.isSafeInteger(actualStart) || !Number.isSafeInteger(actualEnd) || actualStart < 0 || actualStart >= actualEnd || actualEnd > lines.length)
			throw 'Invalid Edit line range. No changes were written.';
		const slice = lines.slice(actualStart, actualEnd);
		const content = slice.join("\n");

		let delta;
		let msg = 'Success.';

		let newContent;
		if (replaceAll) {
			let lastIdx = content.indexOf(oldText);
			if (lastIdx < 0) throw (`"oldText" was not found in lines ${actualStart + 1}-${actualEnd}.`);

			const prefix = content.slice(0, lastIdx);
			newContent = prefix + newText + content.slice(lastIdx + oldText.length).replaceAll(oldText, newText);
			delta = countLines(newContent) - countLines(content);
		} else {
			let count = 0, lastIdx = -1, idx = -1;
			while ((idx = content.indexOf(oldText, idx + 1)) !== -1) {
				count++;
				lastIdx = idx;
			}
			if (count > 1) {
				const matchLines = findStringMatchLines(content, oldText, actualStart);
				throw (`Found ${count} occurrences of the search string at line(s) ${formatLineRanges(matchLines, countLines(oldText))}.
The oldText must identify one location; add distinguishing surrounding lines or use Patch.
No changes were written.`);
			}

			let effectiveSearch = oldText;
			let effectiveReplace = newText;
			if (count === 0) {
				const reindent = findReindentedMatches(slice, oldText.split('\n'), newText.split('\n'));
				if (reindent.matches.length > 1) {
					const positions = reindent.matches.map(match => match.index + actualStart);
					throw (`Exact search failed, and automatic reindent found ${positions.length} matches at line(s) ${formatLineRanges(positions, countLines(oldText))}.
Add more unchanged context and/or correct indentation for "oldText" so it identifies one location.
No changes were written.`);
				}
				if (!reindent.matches.length) {
					let info = '';
					if (reindent.reason) {
						info += `\nAutomatic reindent failed because ${reindent.reason}`;
					}
					if (reindent.firstCandidates?.length) {
						info += `\nIndentation-insensitive candidate(s): ${formatLineRanges(reindent.firstCandidates, 1)}.`;
					}

					throw `"oldText" was not found in lines ${actualStart + 1}-${actualEnd}.${info}
No changes were written.`;
				}

				const match = reindent.matches[0];
				effectiveSearch = match.searchLines.join('\n');
				effectiveReplace = match.replaceLines.join('\n');
				lastIdx = content.indexOf(effectiveSearch);
			}

			const prefix = content.slice(0, lastIdx);
			newContent = prefix + effectiveReplace + content.slice(lastIdx + effectiveSearch.length);
			const prefixLines = actualStart + countLines(prefix);
			const replaceLines = countLines(effectiveReplace);
			const originalLines = countLines(effectiveSearch);
			msg += `
changedRange: ${prefixLines}-${prefixLines + Math.max(0, replaceLines - 1)}`;
			delta = replaceLines - originalLines;
		}

		const newLines = [
			...lines.slice(0, actualStart),
			...newContent.split('\n'),
			...lines.slice(actualEnd)
		];

		const absPath = fs.absPath(path, ctx);
		await fs.write(absPath, newLines.join('\n'), ctx);

		newLines.mtime = Date.now();
		cache.set(absPath, newLines);

		return msg+`
totalLines: ${lines.length + delta} (${delta >= 0 ? '+': ''}${delta})`;
	};

	const atomicEdit = async ({ path, oldTextHash, newText, startLine, endLine }, ctx) => {
		const lines = await readLines(path, ctx);
		const hash = new SHA256().update(lines.slice(startLine, endLine).join("\n")).digest('hex');
		if (hash !== oldTextHash) throw '文件已被外部修改';

		const newLines = [
			...lines.slice(0, startLine),
			...(newText ? newText.split('\n') : []),
			...lines.slice(endLine)
		];

		const absPath = fs.absPath(path, ctx);
		await fs.write(absPath, newLines.join('\n'), ctx);

		newLines.mtime = Date.now();
		cache.set(absPath, newLines);

		return '';
	};

	const write = async ({ path, content, overwrite }, ctx) => {
		const absPath = fs.absPath(path, ctx);
		check: {
			let mtime;
			try {
				mtime = await fs.mtime(absPath, ctx);
			} catch {
				break check;
			}

			if (!overwrite) throw 'File exists but you have never read, Read or Delete it.';
			/*if (!allowExec) {
				let cached = cache.get(absPath);
				if (overwrite !== 'force' && cached && cached.mtime < mtime - 150) throw "File modified externally, Read it.";
			}*/
		}
		await fs.write(absPath, content, ctx, 1);

		const arr = content.split('\n');
		arr.mtime = Date.now();
		cache.set(absPath, arr);
		return `Success.
totalLines: ${arr.length}`;
	};

	const del = filePath => cache.delete(filePath);

	const grep = async ({ pattern, path = "", glob = "**", maxFiles = 50, maxMatchesPerFile = 10, context = 0 }, ctx) => {
		const regExp = compileGrepPattern(pattern);

		let results = '';
		let matchedFiles = 0;

		const [enqueue, waitAll] = createAsyncQueue();

		let listError;
		let files;
		try {
			files = await fs.list({path, pattern: glob, json: true, showDir: false}, ctx);
			if (path) path += '/';
		} catch (e) {
			if (glob !== '**' && glob !== '*' && path !== glob && !path.endsWith("/"+glob)) throw e;
			listError = e;
			files = [["", 'file']];
		}

		for (let j = 0; j < files.length; j++){
			const relPath = files[j][0];
			if (BINARY_EXT.test(relPath)) continue;
			if (matchedFiles >= maxFiles) break;

			await enqueue(async () => {
				if (matchedFiles >= maxFiles) return;

				let content;
				try {
					content = await fs.read(fs.absPath(path + relPath, ctx));
				} catch {
					if (listError) throw listError;
					return;
				}

				if (matchedFiles >= maxFiles) return;
				const lines = content.split("\n");

				const matches = [];
				for (let i = 0; i < lines.length && matches.length < maxMatchesPerFile; i++) {
					regExp.lastIndex = 0;
					if (regExp.test(lines[i])) matches.push(i);
				}
				if (!matches.length) return;

				if (results) results += '\n';
				if (relPath) results += relPath+'\n';
				matchedFiles++;

				let prevI = 0;
				for (let i = 1; i <= matches.length; i++) {
					if (i < matches.length && matches[i] - matches[i-1] <= context * 2) continue;

					if (context && prevI) results += '--\n';

					const start = Math.max(0, matches[prevI] - context);
					const end = Math.min(lines.length, matches[i-1] + context + 1);

					let matchIndex = prevI;
					for (let j = start; j < end; j++) {
						let line = lines[j];
						const isMatch = j === matches[matchIndex];
						if (isMatch) matchIndex++;

						if (line.length > GREP_MAX_COLUMNS) {
							regExp.lastIndex = 0;
							line = line.slice(0, GREP_MAX_COLUMNS) + (isMatch
								? " [... "+[...line.matchAll(regExp)].filter((val) => val.index > GREP_MAX_COLUMNS).length+" more matches]"
								: " [... omitted end of long line]"
							);
						}
						results += (j+1) + (isMatch ? "\x1F" : "-") + line + '\n';
					}
					prevI = i;
				}
			})
		}

		await waitAll();

		return results || '[No match]';
	};

	return { read, patch, edit, write, del, grep, atomicEdit };
}