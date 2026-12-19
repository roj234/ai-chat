import {loadLanguage} from "/src/markdown/highlight.js";
import {readAsString} from "/common/chardet.js";
import {closeWindow, openWindow} from "/src/components/Windows.jsx";
import {audioWidget, createMediaPlayer} from "./MediaPlayer.jsx";
import {showToast} from "/src/components/Layer.js";
import {formatDate, formatSize} from "unconscious/common/Utils.js";
import {renderMarkdownToElement} from "/src/markdown/markdown.js";
import {callFileSystemFunc, FS_SOURCE, resolveVirtualUrl, vfsIdentity} from "../agent/index.js";
import {openFileBrowser} from "./Explorer.jsx";
import {config} from "/src/states.js";
import "./preview.css";
import {vfsDownload} from "./downloader.js";
import {openFileEditor} from "/plugins/explorer/Editor.js";
import {HighlightBox} from "/src/components/TextDiff.jsx";
import {createMarkdownViewer} from "./MarkdownViewer.js";
import {createImageViewer} from "./ImageViewer.jsx";
import {$state} from "unconscious";
import {immutableObjectMap} from "@roj234/shared/objects";

/**
 * @typedef {{ name: string, path: string, size: number, mtime?: number }} DownloadJob
 */

export const IMAGE_EXT = /\.?(?:jpg|jpeg|jpe|jfif|png|apng|gif|webp|bmp|svg|ico|avif|heic|heif)$/i;
export const VIDEO_EXT = /\.?(?:flv|mp4|m4v|ogv|mkv|mov|webm|avi|f4v)$/i;
export const AUDIO_EXT = /\.?(?:mp3|wav|ogg|oga|opus|flac|aac|m4a|mid|midi)$/i;
const TEXT_EXT = /\.?(?:txt|log|rtf)$/i;

const sizeByKind = immutableObjectMap({
	video: { width: 960, height: 600, icon: <i className="ri-file-video-fill" /> },
	audio: { width: 760, height: 500, icon: <i className="ri-file-music-fill" /> },
	binary: { width: 300, height: 200, resizable: false, icon: <i className="ri-file-unknow-fill" /> },
	'too-large': { width: 400, height: 200, resizable: false, icon: <i className="ri-error-warning-fill" /> },
	md: { width: 700, icon: <i className="ri-file-text-fill" /> },
	text: { width: 650, height: 800, icon: <i className="ri-file-code-fill" /> },
	html: { width: 700, icon: <i className="ri-file-code-fill" /> },
	image: { icon: <i className="ri-file-image-fill" /> },
});


const closeBtn = () =>
	<button className="close" onClick={({currentTarget}) => {
		const self = currentTarget.closest(".iframe-warning");
		self.remove();
	}}>✕</button>;

/**
 *
 * @param {AiChat.FileSystemInstance} fs
 * @param {string} s
 * @param {string} path
 * @return {JSX.Element}
 */
function htmlRenderer(fs, s, path) {
	const virtualUrl = resolveVirtualUrl(fs, path);
	if (virtualUrl) {
		if (config.pv_trustHTML) {
			return <iframe sandbox="allow-same-origin allow-scripts allow-downloads allow-forms" src={virtualUrl}/>;
		}
		return <>
			<div className="iframe-warning">
				<i className="ri-error-warning-fill"/>

				<div style="flex:1; font-size:14px; line-height:1.7; color:#6B4E00;">
					<b>受限模式，未运行脚本（脚本可以删你的文件，偷你的密钥）。</b>
				</div>

				<button className="btn danger-focus" onClick={({currentTarget}) => {
					const self = currentTarget.closest(".iframe-warning");
					const frame = self.nextElementSibling;
					frame.sandbox += ' allow-scripts allow-downloads allow-forms';
					frame.src += '';
					self.remove();
				}}>信任
				</button>

				{closeBtn()}
			</div>
			<iframe sandbox="allow-same-origin" src={virtualUrl}/>
		</>;
	}

	return <>
		<div className="iframe-warning">
			<i className="ri-error-warning-fill"/>

			<div style="flex:1; font-size:14px; line-height:1.7; color:#6B4E00;">
				<b>看不到图片、点击没反应？</b>
				请到 <b style="background:#FFE08A; padding:2px 6px; border-radius:4px;">设置 → 数据</b>
				打开 <b>「资源缓存和VFS静态服务」</b>
			</div>

			{closeBtn()}
		</div>
		<iframe sandbox="allow-scripts" srcDoc={s} />
	</>;
}

const PREVIEW_TEXT_MAX = 2000000;
const PREVIEW_NOSW_MAX = 20000000;

const EISDIR = '\0';

/**
 * 打开预览窗口，TODO：实时更新
 * @param {AiChat.FileSystemInstance} fs
 * @param {string} path
 * @param {string} [overrideFileName]
 * @param {'a' | 'y' | 'n' | 't'} [editable]
 * @param {{ size?: number }} [__knownMetadata]
 * @return {Promise<import("/src/components/Windows.jsx").WindowState>}
 */
export async function vfsPreview(fs, path, overrideFileName, editable, __knownMetadata) {
	let data = __knownMetadata ?? (!path ? EISDIR : await callFileSystemFunc(fs, 'readRaw', {path, metaOnly: true}).catch((e) => {
		const msg = e.message || e;
		if (/is ?dir/i.test(msg)) return EISDIR;
		throw e;
	}));
	if (data === EISDIR) return openFileBrowser(fs, path);

	// 允许工具调用打断，加配置项

	let kind = 'binary';

	const filename = path.slice(path.lastIndexOf('/') + 1);
	const extname = filename.slice(filename.lastIndexOf('.') + 1);
	const directUrl = resolveVirtualUrl(fs, path);
	let canEdit = data.size < PREVIEW_TEXT_MAX;

	if (canEdit && extname !== 'svg' && (loadLanguage(extname, true) || TEXT_EXT.test(extname))) {
		kind = 'code';
		if (editable !== 'y') {
			if (extname === 'txt') kind = 'text';
			else if (extname === 'md') kind = 'md';
			else if (/xhtml|html|htm/i.test(extname)) kind = 'html';
		}
		if (editable === 't') return kind === 'code' ? 'y' : 'a'; // 不支持预览，事实上就是编辑

		if (directUrl && kind === 'html') {
			// 直接传原始URL过去就行
		} else {
			// 检测编码
			const blob = await callFileSystemFunc(fs, 'readRaw', {path});
			data = await readAsString(blob);
		}
	} else {
		if (editable === 't') return 'n'; // 不支持编辑，只能预览

		if (IMAGE_EXT.test(extname)) kind = 'image';
		else if (VIDEO_EXT.test(extname)) kind = 'video';
		else if (AUDIO_EXT.test(extname)) kind = 'audio';
		else if (extname === 'pdf') kind = 'pdf';

		if (kind === 'audio' || kind === 'video') {
			return vfsPreviewMedia(fs, [{path, name: overrideFileName || filename, size: data.size}], 0);
		}

		if (directUrl) {
			data.toUrl = () => directUrl;
			data.revokeUrl = () => {};
		}
		else if (data.size > PREVIEW_NOSW_MAX) kind = 'too-large';
		else data = await callFileSystemFunc(fs, 'readRaw', {path});

		editable = 'n';
	}

	if (kind === 'code') return openFileEditor(fs, path, editable !== 'n', extname);
	if (kind === 'image') return vfsPreviewImage([{path, name: overrideFileName || filename}], fs);

	const actionBar = <div className="row">
		{editable !== 'n' && <button className="ri-edit-2-line ghost" title="编辑" onClick={() => {
			closeWindow(previewWindow);
			openFileEditor(fs, path, true, extname);
		}}/>}
		<button className="ri-download-line ghost" title="下载" onClick={() => {
			vfsDownload(fs, path, overrideFileName || filename).catch(err => {
				showToast('下载失败：' + (err?.message ?? err), 'error');
			});
		}}/>
	</div>;

	const previewWindow = openWindow({
		id: "preview "+(kind === 'md'? "-md ": "")+encodeURI(vfsIdentity(fs[FS_SOURCE])+path),
		icon: <i className={"ri-file-3-line"}/>,
		title: path,
		actions: actionBar,
		element: () => {
			let el;
			switch (kind) {
				case 'md':
					el = renderMarkdownToElement(<div className="md" style="margin:16px;margin-right:8px" />, data, {
						fs,
						base: path.slice(0, path.lastIndexOf('/')+1),
					});
					el = createMarkdownViewer(el, actionBar);
				break;
				//case 'pdf': el = <iframe src={data.toUrl()} sandbox={!directUrl ? "" : undefined} width="100%" height="100%" />; break;
				// 这个支持自动折行，等我的编辑器支持再删
				case 'text': el = <HighlightBox code={data} filename={filename} />; break;
				case 'html': el = htmlRenderer(fs, data, path);break;
				default:el = <div className="md col" style="align-items:center;justify-content:center;height:100%;gap:8px">
					<div style="font-size:12px">{formatSize(data.size)} · {formatDate("Y-m-d H:i:s", data.lastModified)}</div>
					<div style="font-size:14px">{kind === 'binary'
						? <>这个扩展名还不支持预览<br/>不过你可以点右上角下载。</>
						: <>
							文件过大，无法在线预览。<br />
							请到 <b>设置 → 数据</b> 中启用 <code>资源缓存和VFS静态服务</code> 后再打开。
						</>
					}</div>
				</div>;
				break;
			}

			return el;
		},
		...sizeByKind[kind]
	});

	return previewWindow;
}

/**
 *
 * @param {{ path: string, name: string, url?: Blob | File }[]} images
 * @param {AiChat.FileSystemInstance} [fs]
 * @param {number} [forcedIndex]
 */
export function vfsPreviewImage(images, fs, forcedIndex) {
	const title = $state("");
	const win = openWindow({
		id: "preview imageView "+(fs ? encodeURI(vfsIdentity(fs[FS_SOURCE])) : ""),
		title,
		icon: <i className="ri-image-line" />,
		maximized: true,
		element: (state) => {
			const result = createImageViewer(title);
			state.setImages = result.setImages;
			return result;
		}
	});
	win.setImages(fs, images, forcedIndex);
	return win;
}

export {createEditorWidget, openFileEditor} from "./Editor.js";
export {createExplorerWidget, openFileBrowser} from "./Explorer.jsx";

export const createAudioPlayerWidget = audioWidget;

export function vfsPreviewMedia(fs, items, index, files) {
	const title = $state('');
	const audio = item => AUDIO_EXT.test(item.path);
	const win = openWindow({
		id: 'preview media ' + encodeURI(vfsIdentity(fs[FS_SOURCE])), title,
		...sizeByKind[audio(items[index]) ? 'audio' : 'video'],
		element(state) {
			const player = createMediaPlayer();
			state.setMedia = player.setMedia;
			return player;
		}
	});
	const read = ({path}) => callFileSystemFunc(fs, 'readRaw', {path});
	win.setMedia(items, index, {
		audio, read,
		select(item) { title.value = item.path; },
		download(item) {
			vfsDownload(fs, item.path, item.name).catch(e => showToast('下载失败：' + e.message, 'error'));
		},
		resolve(item) {
			const url = resolveVirtualUrl(fs, item.path);
			if (url) return url;
			if (item.size > PREVIEW_NOSW_MAX) throw Error('文件过大，请启用资源缓存和 VFS 静态服务');
			return read(item);
		},
		siblings() {return files;}
	});
	return win;
}
