import {GLOBAL_SETTINGS} from "/src/settings.js";
import {config} from "/src/states.js";
import {$state, unconscious} from "unconscious";
import {BlobImage, loadingBlock, prettyError} from "/src/utils/utils.js";
import {jsonFetch} from "/common/fetch-utils.js";
import "./inline-image.css";

import {compressImage} from "/common/imate.js";
import {fileAccess, RunJS} from "/plugins/agent/index.js";

import {compileWorkflow, NodeGraph, randomSeed} from "/common/comfyui.js";
import {registerCodeBlockRenderer} from "/src/markdown/renderer.js";
import {SHA256} from "unconscious/common/SHA256.js";
import {base64DecodeToUint8Array, base64Encode} from "@roj234/shared/base64";
import {inspect} from "@roj234/util-inspect";
import {once, throwDOMException} from "/common/pure-utils.js";
import {DI_settings, onLoad} from "/src/hooks.js";
import {getKV, setKV} from "/src/database.js";
import {openModal} from "/src/components/Layer.js";
import {DocumentLink} from "/plugins/DocumentLink.js";

const readFile = fileAccess("readRaw");
const writeFile = fileAccess("writeRaw");
const deleteFile = fileAccess("delete");

const LONG_EDGE = 1024;

const BUCKETS = [
	{ w: 1,  h: 1  },
	{ w: 4,  h: 3  },
	{ w: 3,  h: 2  },
	{ w: 16, h: 9  },
	{ w: 21, h: 9  },
	{ w: 3,  h: 4  },
	{ w: 2,  h: 3  },
	{ w: 9,  h: 16 },
].map(b => {
	const aspect = b.w / b.h;
	const size = b.w >= b.h
		? { width: LONG_EDGE, height: Math.round(LONG_EDGE * b.h / b.w) }
		: { width: Math.round(LONG_EDGE * b.w / b.h), height: LONG_EDGE };
	return { ...b, aspect, ...size };
});

/** @type {import('unconscious').Reactive<{name:string,code:string}>} */
const COMFY_SCRIPT = $state();

registerCodeBlockRenderer("image", (text, language, node, is_finished, opt) => {
	if (!is_finished) return true;
	const conv = opt.conversation;
	if (!conv?.activatedModules?.has("MultimediaGeneration")) return node.textContent = text;
	const pre = node.closest('pre');
	pre.lang = 'image_';

	const ratio = pre.dataset.ratio;
	const m = ratio ? ["",...ratio.split(':')] : text.match(/^\s*(\d{1,2})\s*[:：]\s*(\d{1,2})\s*\n/);
	let w, h;
	if (m) {
		const a = parseInt(m[1]), b = parseInt(m[2]);
		const r = a / b;

		let bestD = Infinity;
		for (const b of BUCKETS) {
			const d = Math.abs(Math.log(r) - Math.log(b.aspect));
			if (d < bestD) {
				bestD = d;
				w = b.width;
				h = b.height;
			}
		}
	}
	const prompt = m ? text.slice(m[0].length) : text;

	const contentHash = base64Encode(new Uint8Array(new SHA256().update(prompt+'\0'+w+'\0'+h).digest('arraybuffer')), true);
	const contentAddress = '~/rpm/.cache/image/'+contentHash+'.webp';

	const btn = <button className="ri-loop-right-line ghost" title="重新生成" disabled onClick={async() => {
		await deleteFile({
			path: contentAddress,
			ignoreWP: true
		}, {}, conv).catch(() => {});
		btn.disabled = true;
		try {
			await generate(true);
		} finally {
			btn.disabled = false;
		}
	}} />;
	const span = node.previousElementSibling.children[0].children[0];
	span.replaceWith(btn);

	node._value = text;
	const generate = (force) => readFile({
		path: contentAddress
	}, {}, conv).catch(async error => {
		if (!force) {
			if (!/o such|ENOENT/.test(prettyError(error)) || !node.isConnected) throw error;
			// 只有流式生成时才无条件渲染。
			if (!opt.stream) throw '缓存的图像已丢失，尝试重新生成';
		}

		const endpoint = config.mg_img_api;
		if (!endpoint) throw '未配置图像生成API';

		node.replaceChildren(loadingBlock("图像生成中……"));

		const params = {
			seed: randomSeed(),
			prompt,
			width: w,
			height: h
		};

		let blob;

		if (endpoint.endsWith("/prompt")) {
			await loadComfyUIScript();
			const code = unconscious(COMFY_SCRIPT);
			if (!code) throw '未配置ComfyUI工作流';
			const {log, value} = await RunJS.script({
				code: code.code+`(${JSON.stringify(endpoint.slice(0, -7))}, ${JSON.stringify(params)});`,
				timeout: 120,
				thread: conv.id+"-drawer",
				raw: true
			}, null, conv);

			blob = value;
		} else {
			const result = await jsonFetch(endpoint+`/txt2img`, { body: JSON.stringify(params) });
			blob = new Blob([base64DecodeToUint8Array(result.images[0])], { type: 'image/png' });
		}

		const compressed = await compressImage(blob, {
			imageLongLimit: 1024,
			imageSizeLimit: 0.3,
			imageAllowWebp: true
		})

		await writeFile({
			path: contentAddress,
			content: compressed,
			ignoreWP: true
		}, {}, conv);

		return compressed;
	}).then(blob => {
		node.replaceChildren(<div className="row">
			<BlobImage src={blob}/>
			<div className="hint">{prompt}</div>
		</div>);
	}, err => {
		node.replaceChildren(<div className="error">渲染失败：{prettyError(err)}</div>);
	});

	generate().then(() => btn.disabled = false);
});

const makeComfyScript = workflow => {
	const code = compileWorkflow(JSON.parse(workflow));
	const graph = new NodeGraph(Function('g', code));

	const test = (id, node, property) => {
		try {
			graph.get(node, property);
			options[id] = [typeof node === 'string' ? graph.find(node) : node, property];
			return true;
		} catch {}

		return false;
	}

	const options = {};

	test('prompt', 'Prompt', 'value');
	test('prompt', 'Prompt', 'text');
	test('seed', 'Seed', 'value');
	test('width', 'Width', 'value');
	test('height', 'Height', 'value');

	const nodes = graph.nodes;
	for (let i = 0; i < nodes.length; i++) {
		const node = nodes[i];
		const type = node.type;
		if (!options.prompt) {
			if (/TextEncode/.test(type)) {
				for (const k of ['prompt', 'text', 'text_g', 'positive']) {
					if (test('prompt', i, k)) break;
				}
			} else if ('My_LoraInPrompt' === type) {
				test('prompt', i, 'text');
			}
		}
		if (!options.seed) {
			if (/^K?Sampler|^RandomNoise$/.test(type)) {
				test('seed', i, 'seed');
				test('seed', i, 'noise_seed');
			}
		}
		if (!options.width || !options.height) {
			if (/^Empty.*Latent/.test(type)) {
				test('width', i, 'width');
				test('height', i, 'height');
			}
		}
	}

	const errors = [];

	if (!options.prompt) {
		errors.push('新建一个 PrimitiveString 节点，标题改成 Prompt，连到文本编码器的 prompt');
	}
	if (!options.seed) {
		errors.push('新建一个 PrimitiveInt 节点，标题改成 Seed，连到采样器的 seed');
	}
	if (!options.width) {
		errors.push('新建一个 PrimitiveInt 节点，标题改成 Width，连到 LatentImage 的 width');
	}
	if (!options.height) {
		errors.push('新建一个 PrimitiveInt 节点，标题改成 Height，连到 LatentImage 的 height');
	}

	try {
		const obj = graph.toJSON();
		if (options.prompt && !obj[options.prompt[0]]) errors.push('Prompt 没有接到输出');
		if (options.seed && !obj[options.seed[0]]) errors.push('Seed 没有接到输出');
		if (options.width && !obj[options.width[0]]) errors.push('Width 没有接到输出');
		if (options.height && !obj[options.height[0]]) errors.push('Height 没有接到输出');
	} catch (e) {
		errors.push('图构造失败: '+prettyError(e));
	}

	if (errors.length) throwDOMException(errors.join('\n\n'));

	return `
import {comfy,NodeGraph,randomSeed}from'comfy';
const OPTIONS=${inspect(options)};
const GRAPH=g=>{${code}};
return (async (url, opt) => {
  const graph = new NodeGraph(GRAPH);
  opt.seed ??= randomSeed();

  for (const key of Object.keys(opt)) {
    const map = OPTIONS[key];
    graph.set(map[0], map[1], opt[key]);
  }

  const client = comfy(url);
  const task = await client.submit(graph);
  const images = await task.done;
  return await images[0].get();
})`;
}

const MyControl = ({accept, state, id}) => <div className="choice-scroll radio row">
	<label className="btn chip" class:active={state}>
		{() => unconscious(state) ? "更换" : "上传"}
		<input type={"file"} accept={accept} style={"display:none"}
			   onChange={({target}) => {
				   const file = target.files[0];
				   target.value = "";
				   file.text().then(makeComfyScript).then(code => setKV(id, state.value = {name:file.name,code:code})).catch(e => {
					   openModal({
						   title: '工作流导入失败',
						   message: prettyError(e)
					   })
				   });
			   }}/>
	</label>
	<button className="btn danger" disabled={() => !unconscious(state)} style="border-radius:0" onClick={() => {
		setKV(id, state.value = undefined);
	}}>清除
	</button>
	<span style="margin-left:8px">{() => state.name}</span>
</div>

const loadComfyUIScript = once(() => getKV("mg|comfy-script", COMFY_SCRIPT));
const observer = new IntersectionObserver((entries) => {
	if (entries.at(-1).isIntersecting) loadComfyUIScript();
});
const elm = <MyControl accept="*.json" state={COMFY_SCRIPT} id="mg|comfy-script" />;
observer.observe(elm);

const DATALIST_ID = "DL-imageApiProvider";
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
	element: elm,
});

onLoad(() => {
	const owner = DI_settings.byId('mg_img_api');
	owner.append(<datalist id={DATALIST_ID}>
		<option value="http://127.0.0.1:8188/prompt" label="ComfyUI"/>
		<option value="http://127.0.0.1:1234/sdapi/v1" label="Stable-diffusion.cpp"/>
	</datalist>);
	owner.children[0].setAttribute("list", DATALIST_ID);
});
