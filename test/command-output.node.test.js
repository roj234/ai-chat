import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeCommandOutput as decode} from '../backend/routes/fs/command-output.js';

const gbk = Buffer.from('d6d0cec4', 'hex'); // 中文

test('命令输出：空串、UTF-8 和 GBK', () => {
	for (const text of ['', '中文🙂\r\n\n']) assert.equal(decode(Buffer.from(text)), text);
	assert.equal(decode(gbk), '中文');
});

test('命令输出：混合编码保留 CR、LF、CRLF、空行和未换行的末行', () => {
	const bytes = Buffer.concat([Buffer.from('开始\r'), gbk, Buffer.from('\r\n\n结束\n'), gbk]);
	assert.equal(decode(bytes), '开始\r中文\r\n\n结束\n中文');
});

test('命令输出：长 ASCII 前缀后仍检测 GBK', () => {
	const prefix = 'x'.repeat(12000);
	assert.equal(decode(Buffer.concat([Buffer.from(prefix), gbk])), prefix + '中文');
});

test('命令输出：显式指定编码优先于自动检测', () => {
	const ambiguous = Buffer.from('c2a9', 'hex');
	assert.equal(decode(ambiguous), '©');
	assert.equal(decode(ambiguous, 'gbk'), '漏');
	assert.equal(decode(gbk, 'utf-8'), gbk.toString());
});
