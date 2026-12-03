import {GLOBAL_SETTINGS} from "/src/settings.js";

import {DocumentLink} from "../DocumentLink.js";

GLOBAL_SETTINGS.push({
	id: "mg_img_api",
	_tab: "tools",
	name: "-- MG - 角色扮演和类似用途的内联媒体资源生成 v3.0 --\n\n图像生成API",
	type: "input",
	pattern: /^https?:\/\/.+(?:\/sdapi\/v1|\/prompt)$/,
	placeholder: "SD 兼容或 ComfyUI prompt API"
},{
	_tab: "tools",
	name: <>ComfyUI 工作流<span className="spacer" /><DocumentLink href="documents/tts.md">文档</DocumentLink></>,
	title: "使用 Export 而不是 Export (API) 从 ComfyUI 导出",
	type: "element",
},{
	id: "mg_tts_base",
	_tab: "tools",
	name: <>语音生成API (OpenAI兼容)<span className="spacer" /><a href="https://github.com/roj234/qwen3-audio.cpp"><i className="ri-external-link-line" />服务端</a></>,
	type: "input",
	pattern: /^https?:\/\/.+(\/v1)$/,
	placeholder: "http://localhost:1/v1"
},{
	id: "mg_tts_key",
	_tab: "tools",
	name: "语音生成API密钥",
	type: "secret",
});

