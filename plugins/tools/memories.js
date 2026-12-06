import {parseFrontmatter, registerToolset} from "/src/toolset.js";
import {createAsyncQueue} from "/common/pure-utils.js";
import {fileAccess} from "../agent/index.js";
import {debugSymbol} from "unconscious";

// 相当一部分记忆项目都是文件系统的重新发明。
// 用更复杂、更不透明、更难 debug 的方式做 增删改查
//
// 这个工具几乎没有【自动化】属性，这主要因为AiChat是一个前端应用
// 而根本原因是，我认为在这个软件里，用户应该占主导地位
//
// 那你说这是完全闭门造车吗？
// 不完全是。
// 有论文说 RAG / Vector database 对编码代理是过度设计。
// 为什么？
// 我认为是它黑箱且 Agent 无法从错误中学习。
// 文件系统正好在它的反面。
// 那记忆呢？
// 我试了一下，感觉还行，所以我就端上来了，希望你也喜欢。（反正你总是可以用别的MCP。）

const MEMORY_INFO = debugSymbol("Memories");
const glob = fileAccess("list");
const readFile = fileAccess("read");
const readRaw = fileAccess("readRaw");
const writeBinary = fileAccess("writeRaw");
const mkDir = fileAccess("mkdir");

const copyFile = (name, conv) => fetch("memory/"+name).then(res => res.blob()).then(blob => writeBinary({
	path: '~/memory/'+name,
	content: blob,
	ignoreWP: true
}, 0, conv));

async function getMemoryCache(conv) {
	let memoryCache = conv[MEMORY_INFO];
	if (!memoryCache) {
		let prompt = '<memory>\n';

		//const fs = conv.mnt['memory'];

		try {
			prompt += await (await readRaw({path: "~/memory/BOOTSTRAP.md"}, 0, conv)).text() + '\n';
			//delete fs.fs_readonly;
			return prompt + '</memory>';
		} catch {}

		try {
			prompt += await (await readRaw({path: "~/memory/IDENTITY.md"}, 0, conv)).text() + "\n\n"
				+ await (await readRaw({path: "~/memory/USER.md"}, 0, conv)).text() + "\n\n"
				+ await (await readRaw({path: "~/memory/MEMORY.md"}, 0, conv)).text() + "\n\n";
		} catch (e) {
			const memoryList = (await (await fetch('memory.lst')).text()).split('\n');
			await Promise.all([
				...memoryList.map(file => copyFile(file, conv)),
				mkDir({ path: "~/memory/root" }, 0, conv)
			]).catch(() => { throw e; });
			return getMemoryCache(conv);
		}
		prompt += `# Memories (in '~/memory/root/')`;

		const memories = await glob({
			path: "~/memory/root",
			pattern: "*.md",
			json: true
		}, 0, conv);

		const [enqueue, finish] = createAsyncQueue();
		for (const [relPath] of memories) {
			const path = "~/memory/root/"+relPath;
			await enqueue(async () => {
				const str = await readFile({
					path,
					format: 'frontmatter'
				}, 0, conv);

				const [metadata, content, offset] = parseFrontmatter(str);
				const {tags} = metadata;
				prompt += `[${tags.slice(0, 100)}](${relPath})
`;
			});
		}

		await finish();

		if (memories.length > 100)
			prompt += `
There are ${memories.length} in total, which > 100. You should remove stale entries with user now.`

		return conv[MEMORY_INFO] = prompt + '</memory>';
	}

	return memoryCache;
}

registerToolset("Memories", "人格与长期记忆 [管理](aint-fs://memory)", [], {
	systemPrompt: getMemoryCache,
	async onActivated(conv) {
		(conv.mnt ??= {})["memory"] ??= {
			fs_builtin: true,
			fs_base: "memory",
			fs_name: "长期记忆",
			//fs_readonly: true
		};
		await getMemoryCache(conv);
		return [];
	},
	onDeactivated(conv) {
		const mnt = conv.mnt;
		if (mnt) delete mnt.memory;
	}
});
