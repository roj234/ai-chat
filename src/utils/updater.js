import {$store, $update} from "unconscious";
import {openModal} from "../components/Layer.js";
import {renderMarkdownToElement} from "../markdown/markdown.js";

/**
 * @typedef {{
 *         hasUpdate: boolean,
 *         latestVersion: number,
 *         releaseNote: string,
 *         releaseUrl: string,
 *         publishedAt: string
 * }} UpdateInfo
 */

/**
 *
 * @type {import("unconscious").Reactive<{
 *     time: number,
 *     retryAfter: number,
 *     version: string,
 *     info: UpdateInfo
 * }>}
 */
const updateInfo = $store("update", {}, {persist: true});

/**
 *
 * @param {boolean=} force 预留？
 * @return {Promise<UpdateInfo>}
 */
async function checkUpdate_(force) {
	const lastCheckTime = updateInfo.time ?? 0;
	const time = Date.now();
	const canCheck = time > (updateInfo.retryAfter ?? 0) && time - lastCheckTime > 4000000;

	let info = updateInfo.info;
	if (!canCheck && updateInfo.version !== BUILD_NUMBER && info) return info;

	const url = `https://api.github.com/repos/roj234/ai-chat/releases/latest`;
	const response = await fetch(url, { headers: {
			Accept: 'application/vnd.github+json',
			'X-GitHub-Api-Version': '2022-11-28',
		}
	});

	if (response.status === 403) {
		const remaining = response.headers.get('x-ratelimit-remaining');
		if (remaining === '0') {
			const after = parseInt(response.headers.get("x-ratelimit-reset")) * 1000;
			updateInfo.retryAfter = after;
			return new Promise((resolve) => setTimeout(() => resolve(checkUpdate_(force)), after - Date.now()));
		}
	}

	if (!response.ok) {
		updateInfo.value = {time: Date.now()};
		throw new Error(`请求失败: ${response.status} ${response.statusText}`);
	}

	const release = await response.json();

	const author = release.author;
	if (author.type !== "Bot" || author.login !== "github-actions[bot]")
		throw new Error("版本发布者不可信");

	const message = release.body;
	const latestVersion = parseInt(release.tag_name.replace(/^v/, ''));
	let hasUpdate = BUILD_NUMBER < latestVersion;

	info = {
		hasUpdate,
		releaseNote: message,
		latestVersion,
		releaseUrl: release.html_url,
		publishedAt: release.published_at,
		prompted: info?.prompted
	};

	updateInfo.value = {
		version: BUILD_NUMBER,
		time,
		info
	}

	return info;
}

const styleText = `
.update-modal {width: min(680px, calc(100vw - 32px));
.-d {display: flex;flex-direction: column;gap: 4px;
.-v {color: var(--text);font-size: 1.15em;font-weight: 700;}
& time {color: var(--muted);font-size: .8em;}
.-rn {margin-top: 10px;padding-top: 10px;border-top: 1px solid var(--border);color: var(--text);overflow-wrap: anywhere;}
}}`;

/** 显示版本更新详情；发布说明使用和消息相同的 Markdown 渲染器。 */
const showUpdateDialog = (info) => {
	openModal({
		title: "发现新版本",
		className: "update-modal",
		message: <div className="-d">
			<style>{styleText}</style>
			<div className="-v">v{info.latestVersion} 已发布</div>
			<time>{new Date(info.publishedAt).toLocaleString()}</time>
			{renderMarkdownToElement(<div className="-rn"/>, info.releaseNote || "无更新说明。")}
		</div>,
		confirmMessage: "前往下载",
		cancelMessage: "下次一定",
		onConfirm() {
			window.open(info.releaseUrl, "_blank", "noopener,noreferrer");
		},
		onCancel() {
			info.prompted = info.latestVersion;
			$update(updateInfo);
		}
	});
};

export const checkUpdate = (updateLink) => {
	checkUpdate_().then((info) => {
		if (info.hasUpdate) {
			updateLink.href = info.releaseUrl;
			updateLink.title = "下载更新";
			updateLink.onclick = (event) => {
				event.preventDefault();
				showUpdateDialog(info);
			};
			updateLink.append(<sup title={"发布时间: "+info.publishedAt} style={"color:red"}>*v{info.latestVersion}已可用</sup>);
			if (info.prompted !== info.latestVersion) showUpdateDialog(info);
		}
	});
}
