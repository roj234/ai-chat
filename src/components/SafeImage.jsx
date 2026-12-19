import {$cleanup, $state, unconscious} from "unconscious";

import "./SafeImage.css";
import {isLanAddress} from "/common/isLanAddress.js";
import {loadingBlock, prettyError} from "../utils/utils.js";
import {EVENT_BUS} from "../states.js";
import {callPreviewImage} from "../utils/preview-bridge.js";
import {detectImageBackground} from "../../common/imate.js";

const whiteList = new Set([
	"img.shields.io",
	"latex.codecogs.com",
	"quickchart.io",

	"images.pexels.com",
	"pixabay.com",
	"images.unsplash.com",

	"user-images.githubusercontent.com",
	"avatars.githubusercontent.com"
]);

export function SafeImage({src, title = "", external, fs}) {
	const state = $state("");
	let image, error;

	return <div className="safe-image">
		{() => {
			let url = unconscious(src);

			if (state.value === "error") {
				return <div className="my-box error">
					<span>❌ {prettyError(error || '图像加载失败')}</span>
					<button className={"btn ghost"} onClick={() => state.value = "loading"}>重试</button>
				</div>
			}

			if (!state.value) {
				let safe = typeof url !== 'string' || url.startsWith("blob:") || url.startsWith("data:");
				if (!external && !safe && !/^https?:\/\//i.test(url)) {
					const tmp = EVENT_BUS.post(['resolveUrl'], url, fs);
					if (tmp instanceof Promise) {
						tmp.then(
							([first]) => {
								state.value = "loading";
								src = first
							},
							(e) => {
								state.value = 'error';
								error = e;
							}
						);
						return loadingBlock("图像加载中……");
					} else if (tmp) {
						safe = true;
						url = tmp;
					}
				}

				if (!safe) {
					// normalize
					url = <a href={url} />.href;
					safe = isLanAddress(url);
					if (!safe) {
						let domain = 'unknown';
						try {
							domain = new URL(url).hostname;
						} catch {}

						if (!whiteList.has(domain)) {
							return <div className="my-box warning">
								<span className="icon" title={url}>⚠️ 来自 { domain } 的图像</span>
								<button className={"btn ghost"} onClick={() => state.value = "loading"}>加载</button>
							</div>
						}
					}
				}

				state.value = "loading";
			}

			if (state.value === "loading") {
				image = <img
					referrerPolicy="no-referrer"
					alt={title}
					src={typeof url === 'string' ? url : url.toUrl()} title={title}
					onLoad={() => {
						state.value = "loaded";

						// png 和 webp 后续看情况加
						if (/\.svg$/i.test(url.name ?? url)) {
							const bg = detectImageBackground(image);
							if (bg) image.className = bg;
						}
					}}
					onError={() => {
						state.value = "error";
					}}
					onClick={() => callPreviewImage(url)}
				/>;
				$cleanup(image, () => url.revokeUrl?.());

				return loadingBlock("图像加载中……");
			}

			return image;
		}}
	</div>;
}