import {config, EVENT_BUS, selectedConversation} from "/src/states.js";
import {$state, unconscious} from "unconscious";
import {createFileSystem, FS_SOURCE, getFileSystem} from "../agent/index.js";
import {GLOBAL_SETTINGS} from "/src/settings.js";
import {prefixTitle, registerToolset} from "/src/toolset.js";
import {normalizePath} from "@roj234/shared/path";
import {onLoad} from "/src/hooks.js";
import {PROMISE_CATCH} from "/common/pure-utils.js";

EVENT_BUS.on(['getMenu', 'dev'], items => {
	const set = config.pv_trustHTML;
	items.push({ icon: set ? "ri-checkbox-line" : "ri-checkbox-blank-line", label: "信任所有 HTML 脚本", danger: !set, act: () => config.pv_trustHTML ^= 1 })
})

GLOBAL_SETTINGS.push({
	id: "pv_trustHTML",
	type: "radio",
	_tab: "hide",
	required: true,
	choices: {
		"否": 0,
		"是": 1
	}
},{
	name: "-- FileManager --",
	_tab: "customize",
},{
	id: "pv_thumbnail",
	name: "文件管理显示缩略图",
	type: "radio",
	_tab: "customize",
	required: true,
	choices: {
		"是": 1,
		"否": 0,
	}
},{
	id: "pv_keepMTime",
	name: "上传文件保留修改时间",
	type: "radio",
	_tab: "customize",
	inline: true,
	required: true,
	choices: {
		"是": 1,
		"否": 0,
	}
})

EVENT_BUS.on('viewFile', async (path, _, node, fs) => {
	const url = new URL(path, 'file:///');
	let hostname = url.hostname;
	path = decodeURIComponent(hostname+url.pathname.slice(hostname?0:1));

	if (fs == null) {
		const conv = unconscious(selectedConversation);
		if (!conv) return;
		[path, fs] = await getFileSystem(path, conv, true);
	}

	const editable = fs[FS_SOURCE].fs_readonly ? 'n' : 'a';
	const hash = url.hash;
	const showLine = /^#L(\d+)/.exec(hash);
	if (showLine) return (await import("./preview.js")).openFileEditor(fs, path, editable, path.slice(path.lastIndexOf('.')+1), { line: parseInt(showLine[1], 10) });
	return (await import("./preview.js")).vfsPreview(fs, path, node?.textContent, editable);
});
EVENT_BUS.on('pvi', async (blob, _, name) => {
	return (await import("./preview.js")).vfsPreviewImage([{url: blob, name}]);
});
EVENT_BUS.on('pva', async (blob) => (await import("./preview.js")).createAudioPlayerWidget(blob));
EVENT_BUS.on('pve', async (options) => (await import("./preview.js")).createEditorWidget(options));
EVENT_BUS.on('pvex', async (fs, _, cwd) => (await import("./preview.js")).createExplorerWidget(fs, cwd ?? $state("")));

/**
 * @type {AiChat.FunctionTool}
 * @private
 */
const OpenFile = {
	name: "OpenFile",
	requireUI: true,
	description: "Open a file or folder for the user, or highlight a file in its containing folder.",
	parameters: {
		type: "object",
		properties: {
			path: {
				type: "string",
				description: "Path to open. If `file` is provided, this must be its containing folder."
			},
			file: {
				type: "string",
				description: "Name of the file to highlight instead of opening it. Use the filename only, not a path."
			}
		},
		required: ["path"]
	},

	title: prefixTitle("打开"),
	async script({path, file}, ctx, conv) {
		let fs;
		[path, fs] = await getFileSystem(path, conv);
		const editable = fs[FS_SOURCE].fs_readonly ? 'n' : 'a';
		const mod = await import("./preview.js");
		const myPath = normalizePath(path).join('/');
		if (file) {
			await mod.openFileBrowser(fs, myPath, file ? myPath+'/'+file : null)
		} else {
			await mod.vfsPreview(fs, myPath, null, editable);
		}
		return 'Opened';
	}
};

registerToolset("OpenFile", "打开文件夹", [OpenFile], {
	depend: ['Files'],
	default: true
});

// UI
onLoad(() => {
	const pos = document.querySelector("aside.sidebar .ri-wrench-line").parentElement;
	pos.insertBefore(<button className={"ri-folder-open-line btn ghost"} title="管理文件系统" onClick={() => createFileSystem({
		fs_label: "选择要管理的文件系统",
		_noupdate: true
	}).then((fs) => {
		return EVENT_BUS.post(['viewFile'], '', null, fs);
	}, PROMISE_CATCH)} />, pos.lastElementChild);
});