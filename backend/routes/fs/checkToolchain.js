import os from "node:os";
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {promisify} from "node:util";
import {exec} from "node:child_process";
import {safeStat} from "@roj234/ie/utils/serveFile.js";
import {sleep} from "/common/pure-utils.js";

const execPromise = promisify(exec);

/**
 * 异步执行命令，带超时
 * @param {string} cmd 要执行的命令
 * @returns {Promise<{ success: boolean, output?: string, error?: string }>}
 */
export async function execCommand(cmd) {
	try {
		const options = {
			encoding: 'utf8',
			timeout: 5000
		};
		const { stdout, stderr } = await execPromise(cmd, options);
		// 有些工具（如 java -version）输出在 stderr，合并处理并提取第一行
		const output = (stdout + stderr).trim().split('\n')[0];
		return { success: true, output };
	} catch (err) {
		let errorMsg = '';
		if (err.killed) {
			errorMsg = 'timeout';
		} else {
			errorMsg = err.stderr ? err.stderr.toString().trim() : err.message;
		}
		return { success: false, error: errorMsg };
	}
}

/**
 * 收集工具版本信息
 */
async function checkToolchain() {
	let [
		gitResult,
		bashResult,
		bashMSYSResult,
		python3Result,
		pythonResult,
		npmResult,
		cppResult,
	] = await Promise.all([
		'git --version',
		'bash --help',
		'bash -c "cmd /c echo /a"',
		'python3 --version',
		'python --version',
		'npm --version',
		'g++ --version',
	].map(execCommand));

	const simplePattern = /^[a-zA-Z]+\s+(?:version\s+)?("?)(\S+\1)/;
	const commonMatch = (result, name) => result.success ? name+' '+result.output.match(simplePattern)?.[2] || result.output : `No ${name} found`;

	const env = [
		`${os.platform()} ${os.arch()} ${os.release()}`,
	];

	if (bashResult.success) {
		const single = "No automatic path conversion, use **single** slashes (`cmd /c`)";
		const double = "Has automatic path conversion, Use **double** slashes (`cmd //c`)";

		const output = bashResult.output;
		const match = output.match(/^BusyBox (v[\d.]+)/);
		if (match) {
			env.push('BusyBox bash '+match[1]+' ('+single+')');
		} else {
			let dialect;
			if (os.platform() === 'win32') {
				const output = bashMSYSResult.output;
				dialect = output === '/a' ? single : output.endsWith('/a') ? double : '';
				if (dialect) dialect =' ('+dialect+')';
			}
			env.push((!output.includes('bash')?'bash: ':'')+output+dialect);
		}
	}

	env.push(
		commonMatch(gitResult, 'git'),
		'node '+process.version,
		npmResult.success ? 'npm '+npmResult.output : 'No npm found',
	);

	if (python3Result.success) env.push(commonMatch(python3Result, 'python3'));
	else if (pythonResult.success) env.push(commonMatch(pythonResult, 'python'));
	else env.push('No python/python3 found');

	if (cppResult.success) {
		env.push(cppResult.output.match(simplePattern)?.[0] || cppResult.output);
	} else {
		const clangResult = await execCommand('clang++ --version');
		if (clangResult.success) env.push(clangResult.output.match(simplePattern)?.[0] || clangResult.output);
	}

	return env;
}

let prompt;
export async function getToolchainPrompt(forceRecheck) {
	if (!prompt || forceRecheck) {
		console.log("正在检测环境，稍等");
		prompt = (await checkToolchain()).join('\n');
	}
	return prompt;
}

const DOWNLOAD_URL = 'https://frippery.org/files/busybox/busybox64u.exe';

const log = (...a) => console.log(...a);

const BIN_DIR = path.resolve(path.join(import.meta.dirname, 'bin'));
const TARGET = path.join(BIN_DIR, 'bash.exe');

/** 改名（Windows 上被占用的 exe 会 EPERM/EBUSY，重试） */
async function renameWithRetry(from, to, timeoutMs = 1500) {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		try {
			await fsp.rename(from, to);
			return true;
		} catch (e) {
			if (!['EPERM', 'EBUSY', 'EACCES', 'EEXIST'].includes(e.code) || Date.now() > deadline) throw e;
			await sleep(120);
		}
	}
}

export async function updateBash() {
	if (process.platform !== 'win32') return;

	await fsp.mkdir(BIN_DIR, {recursive: true});

	const TEMP_FILE = TARGET+".tmp";
	const tmpStat = await safeStat(TEMP_FILE);

	if (tmpStat.size > 0) {
		await renameWithRetry(TEMP_FILE, TARGET);
		prompt = null;
		log("[update-bash] busybox-w32 已更新");
	}

	const stat = await safeStat(TARGET);
	const ac = new AbortController;

	const timeout = setTimeout(() => ac.abort(), 10000);

	const res = await fetch(DOWNLOAD_URL, {
		method: 'GET',
		redirect: 'follow',
		headers: stat.mtime ? { 'If-Modified-Since': `${stat.mtime.toUTCString()}`, } : undefined,
		signal: ac.signal,
	}).catch(() => {});

	if (!res?.ok) {
		if (res?.status === 304) log("[update-bash] 无更新");
		else log("[update-bash] 网络错误", res);
		return;
	}

	clearTimeout(timeout);

	const date = Date.parse(res.headers.get('last-modified')) / 1000 || null;
	const length = parseInt(res.headers.get('content-length')) || null;
	let downloaded = 0;

	if (length > 1048576) throw new Error("[update-bash] 新版本太大");

	const reader = res.body.getReader();
	const handle = await fsp.open(TEMP_FILE, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL);

	while (true) {
		const {done, value} = await reader.read();
		if (done) break;

		await handle.write(value);

		downloaded += value.length;
		if (length) {
			const pct = Math.floor(downloaded / length * 100);
			if (pct % 10 === 0) process.stdout.write(`\r  busybox-w32 下载中… ${pct}% (${(downloaded / 1048576).toFixed(2)} MB)`);
		}

		if (downloaded > 1048576) {
			await handle.close();
			await fsp.rm(TEMP_FILE);

			throw new Error("[update-bash] 新版本太大");
		}
	}

	if (date != null) await handle.utimes(date, date);
	await handle.close();

	log('');
	await renameWithRetry(TEMP_FILE, TARGET).catch(e => log(`[update-bash] bash.exe 正在使用，将在重启后更新`));

	prompt = null;
	log("[update-bash] busybox-w32 已更新");
}
