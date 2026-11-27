import {DI_settings, onLoad} from "/src/hooks.js";
import {FS_SOURCE} from "./agent/index.js";
import {EVENT_BUS} from "/src/states.js";

const internalFileSystem = {
	readRaw: async ({path, stream, offset}) => {
		const r = await fetch(path);
		if (!offset && stream) return r;

		let blob = await r.blob();
		blob.toUrl = () => path;

		if (offset) blob = blob.slice(offset);
		return stream ? new Response(blob, { headers: { 'content-length': String(blob.size) } }) : blob;
	},
};
internalFileSystem[FS_SOURCE] = {fs_type: "web",fs_readonly: true};

export const DocumentLink = ({href}, children) => <a href="#" onClick.prevent={() => {
	EVENT_BUS.post(['viewFile'], href, null, internalFileSystem);
}}>{children}</a>;

onLoad(() => {
	const el = DI_settings.byId('aux');
	el.append(<DocumentLink href="README_doc.md">文档</DocumentLink>);
});