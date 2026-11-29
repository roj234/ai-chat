// 这个是沙箱里的模块！
export * from "./comfyui.js";
import {mkdir, writeFile} from 'node:fs/promises';
import {inspect} from "@roj234/util-inspect";
import path from 'node:path';
import {notify} from 'tools';

let onDraw;
try {
	onDraw = (await import("@host/comfy")).onDraw;
} catch {}

// 请求白名单格式：^(?:http|ws)s?://localhost:8188/(?:prompt|ws|upload/image|view|api/(?:jobs|interrupt$))

const asyncTasks = new Map();

export const getTask = id => asyncTasks.get(id);

export const progressUI = () => {
	let id;
	return (p) => {
		id ??= p.id;
		p.id = id;
		onDraw(p).then(cancel => {
			if (cancel) {
				getTask(id)?.cancel('Aborted by user');
			}
		})
	};
}

/**
 * @param {Comfy.TaskHandle} task
 * @param {string} saveDir
 * @return {Promise<{ type: Comfy.MediaType, name: string, size: number }[]>}
 */
export const waitTask = async (task, saveDir) => {
	const asyncDownload = !!process.env.COMFY_ASYNC;
	if (asyncDownload) {
		const id = task.id;
		console.log(`[Comfy] 任务 ${id} 已提交，请等待通知`);
		asyncTasks.set(id, task);
		task.done.then(() => downloadAll(task, saveDir)).then(results => {
			asyncTasks.delete(id);
			return notify(`[Comfy] 任务 ${id} 完成，产物：\n`+results.map(s => s.path+"\t"+s.size+"B").join('\n'));
		}).catch(err => {
			asyncTasks.delete(id);
			return notify(`[Comfy] 任务 ${id} 失败，异常：\n`+inspect(err));
		});
		return [];
	}

	return downloadAll(task, saveDir);
};

export const downloadAll = async (task, saveDir) => {
	await mkdir(saveDir, { recursive: true });
	const files = await task.done;
	const dup = new Set;
	const tasks = [];
	const results = [];
	for (let i = 0; i < files.length; i++) {
		const file = files[i];

		let n = 0;
		let name = file.name, name1 = name;

		const ext = path.extname(name);
		if (dup.has(name1)) name1 = name.slice(0, -ext.length)+'_'+(++n)+ext;

		tasks.push(file.get().then(blob => {
			return writeFile(path.join(saveDir, name1), blob).then(() => {
				results.push({ type: file.type, name: name1, size: blob.size });
			});
		}).catch((e) => {
			results.push({ type: file.type, name: name1, error: e });
		}));
	}

	await Promise.allSettled(tasks);
	return results;
};