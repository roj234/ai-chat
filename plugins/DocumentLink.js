import {DI_settings, onLoad} from "/src/hooks.js";
import {FS_SOURCE} from "./agent/index.js";
import {EVENT_BUS} from "/src/states.js";

const DocumentFileSystem = {
	readRaw: async ({path, stream, offset}) => {
		const r = await fetch(path);
		if (!offset && stream) return r;

		let blob = await r.blob();
		blob.toUrl = () => path;

		if (offset) blob = blob.slice(offset);
		return stream ? new Response(blob, { headers: { 'content-length': String(blob.size) } }) : blob;
	},
};
DocumentFileSystem[FS_SOURCE] = {fs_type: "doc",fs_readonly: true};

EVENT_BUS.on(['mdURI', 'aint-help'], (uri, _, a) => {
	a.onclick = ev => {
		EVENT_BUS.post(['viewFile'], uri.slice(10), null, DocumentFileSystem);
	};
	a.style.cursor = 'pointer';
	return true;
});

export const DocumentLink = ({href}, children) => <a href="#" onClick.prevent={() => {
	EVENT_BUS.post(['viewFile'], href, null, DocumentFileSystem);
}}>{children}</a>;

onLoad(() => {
	const el = DI_settings.byId('aux');
	el.append(<DocumentLink href="README_doc.md">文档</DocumentLink>);
});