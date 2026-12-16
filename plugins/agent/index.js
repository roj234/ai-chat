import {COMMAND_REGISTRY} from "/src/commands.js";
import {VHandle} from "./VirtualFileSystem.js";
import {createWebFileSystem} from "./WebFSDriver.js";
import {unconscious} from "unconscious";
import {EVENT_BUS, selectedConversation} from "/src/states.js";
import {callFileSystemFunc, createFileSystem, FS_SOURCE, getFileSystem} from "./Mounts.js";

export {fileAccess, createFileSystem, createFileSystemAsync, callFileSystemFunc, getFileSystem, FS_SOURCE, FS_INSTANCE, vfsIdentity} from "./Mounts.js";
export {getChangeableFiles, FileChangerNames} from "./overwrite-monitor.js";

export {VHandle, SimpleDirectory, NAMED_VFS} from "./VirtualFileSystem.js";
export {RunJS, JS_HOST_MODULES, JS_SANDBOX_MODULES} from "./run_js.js";
export {getSkillCache} from "./skills.js";

/**
 *
 * @param {import("unconscious/common/NestedMap.js").NestedMap} map
 * @param {AiChat.Mount} [options]
 * @return {Promise<AiChat.FileSystemInstance>}
 */
export const createVirtualFileSystem = (map, options) => createWebFileSystem(new VHandle(map), options);

export const SW_VFS_TYPES = new Set(['local', 'opfs', 'db', 'api']);

/**
 *
 * @param {AiChat.FileSystemInstance} fs
 * @param {string} path
 * @return {?string}
 */
export const resolveVirtualUrl = (fs, path) => {
	const sw = navigator.serviceWorker?.controller;
	const mount = fs[FS_SOURCE];
	if (sw && mount && !mount.fs_branch && SW_VFS_TYPES.has(mount.fs_type)) return "vfs/"+(mount.fs_type+'@'+encodeURIComponent(mount.fs_base||'')+"@"+encodeURIComponent(mount.fs_server||''))+"/"+encodeURIComponent(path).replaceAll("%2F", "/");
};

EVENT_BUS.on('resolveUrl', async (path, _, fs) => {
	const url = new URL(path, 'file:///');
	let hostname = url.hostname;
	path = decodeURIComponent(hostname+url.pathname.slice(hostname?0:1));

	if (fs == null) {
		const conv = unconscious(selectedConversation);
		if (!conv) return;
		[path, fs] = await getFileSystem(path, conv, true);
	}

	const fsType = fs[FS_SOURCE].fs_type;
	return (fsType !== 'local' && fsType !== 'opfs' && resolveVirtualUrl(fs, path)) || callFileSystemFunc(fs, 'readRaw', { path: path });
});

EVENT_BUS.on(['mdURI', 'aint-fs'], (uri, _, a) => {
	const path = uri.slice(10);
	a.onclick = async ev => {
		const definition = unconscious(selectedConversation)?.mnt?.[path] ?? {
			fs_builtin: true,
			fs_base: path,
			fs_name: path,
		};
		const fs = await createFileSystem(definition);
		EVENT_BUS.post(['viewFile'], '', null, fs);
	};
	a.style.cursor = 'pointer';
	return true;
});

COMMAND_REGISTRY['vfs'] = [
	() => {
		const conv = unconscious(selectedConversation);
		import("./VFSManager.js").then(mod => mod.openVFSDialog(conv));
	},
	"打开文件管理窗口",
];