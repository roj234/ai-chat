import {BY_PTC, getToolParameters, registerToolset, toolScriptRegistry} from "/src/toolset.js";
import {GLOBAL_SETTINGS} from "/src/settings.js";
import {config, updateMessageIf} from "/src/states.js";
import {callCreateAudioPlayer} from "/src/utils/preview-bridge.js";
import {$state, unconscious} from "unconscious";
import {BlobImage, loadingBlock, prettyError} from "/src/utils/utils.js";
import {jsonFetch} from "/common/fetch-utils.js";
import "./multimedia_generation.css";

import {compressImage} from "/common/imate.js";
import {createFileSystem, fileAccess, JS_HOST_MODULES, RunJS} from "../agent/index.js";

import {compileWorkflow, NodeGraph, randomSeed} from "/common/comfyui.js";
import {registerCodeBlockRenderer} from "/src/markdown/renderer.js";
import {SHA256} from "unconscious/common/SHA256.js";
import {base64DecodeToUint8Array, base64Encode} from "@roj234/shared/base64";
import {inspect} from "@roj234/util-inspect";
import {throwDOMException} from "/common/pure-utils.js";
import {DI_settings, onLoad} from "/src/hooks.js";
import {getKV, setKV} from "/src/database.js";
import {openModal} from "/src/components/Layer.js";
import {DocumentLink} from "../DocumentLink.js";
import {debugSymbol} from "@roj234/shared";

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

registerCodeBlockRenderer("image", (text, language, node, is_finished, context) => {
	if (!is_finished) return true;
	const conv = context.conversation;
	if (!conv?.activatedModules?.has("MultimediaGeneration")) return;

	const contentHash = base64Encode(new Uint8Array(new SHA256().update(text).digest('arraybuffer')), true);
	const contentAddress = 'rpm/image/'+contentHash+'.webp';

	const m = text.match(/^\s*(\d{1,2})\s*[:：]\s*(\d{1,2})\s*\n/);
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

	const btn = <button className="ri-loop-right-line ghost" title="重新生成" disabled onClick={async() => {
		await deleteFile({
			path: contentAddress
		}, {}, conv);
		btn.disabled = true;
		try {
			await generate();
		} finally {
			btn.disabled = false;
		}
	}} />;
	node.previousElementSibling.children[0].children[0].replaceWith(btn)

	node._value = text;
	const generate = () => readFile({
		path: contentAddress
	}, {}, conv).catch(async error => {
		if (!String(error).includes("o such") || !node.isConnected) throw error;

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
			content: compressed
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

const lameUrl = import.meta.env.DEV ? new URL('/assets/lame.min.mjs', import.meta.url).href : './lame.min.mjs';

registerCodeBlockRenderer("voice", (text, language, node, is_finished, context) => {
	if (!is_finished) return true;
	const conv = context.conversation;
	if (!conv?.activatedModules?.has("MultimediaGeneration")) return;

	const contentHash = base64Encode(new Uint8Array(new SHA256().update(text).digest('arraybuffer')), true);
	const contentAddress = 'rpm/voice/'+contentHash+'.webm';

	const [voice, prompt] = text.split('\n', 2);

	readFile({
		path: contentAddress
	}, {}, conv).catch(async error => {
		node.replaceChildren(loadingBlock("音频生成中……"));

		const endpoint = config.mg_tts_api;
		if (!endpoint) throw '未配置语音生成API';

		const r = await fetch(endpoint+'/audio/speech', {
			method: 'POST',
			headers: {'Content-Type': 'application/json'},
			body: JSON.stringify({
				model: 'qwen3-tts',
				input: text,
				voice,
				language,
				response_format: 'ogg'
			})
		});

		if (!r.ok) {
			let message = await r.text();
			try {
				message = JSON.parse(message);
			} catch {}
			throw new Error(message);
		}

		const audio = await r.blob();

		const compressed = audio;

		await writeFile({
			path: contentAddress,
			content: compressed
		}, {}, conv);

		return compressed;
	}).then(blob => {
		node.replaceChildren(<div className="row">
			{callCreateAudioPlayer(blob)}
			<div className="hint">{prompt}</div>
		</div>);
	}, err => {
		node.replaceChildren(<div className="error">渲染失败：{prettyError(err)}</div>)
	});
});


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
	element: <MyControl accept="*.json" state={COMFY_SCRIPT} id="mg|comfy-script" />,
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

registerToolset("MultimediaGeneration", "角色扮演和类似用途的内联媒体资源生成", [], {
	async onActivated(conv) {
		await createFileSystem(conv);
		return [];
	}
});

const PTC_UI_ID = '\0MG:DRAW';
const PTC_UI_STATE = debugSymbol("ComfyUI Progress");
const PTC_DOM = debugSymbol("ComfyUI Preview DOM");

toolScriptRegistry[PTC_UI_ID] = {
	title(tc, ctx) {
		return "ComfyUI 生图 "+getToolParameters(ctx, tc).id;
	},
	renderer(ctx) {
		return ctx[PTC_DOM];
	}
};

onLoad(() => {
	getKV("mg|comfy-script", COMFY_SCRIPT);

	const owner = DI_settings.byId('mg_img_api');
	owner.append(<datalist id={DATALIST_ID}>
		<option value={"http://127.0.0.1:8188/prompt"} label={"ComfyUI"}/>
		<option value={"http://127.0.0.1:1234/sdapi/v1"} label={"Stable-diffusion.cpp"}/>
	</datalist>);
	owner.children[0].setAttribute("list", DATALIST_ID);
});

JS_HOST_MODULES['@host/comfy'] = (conv, ctx, onEnded) => ({
	/**
	 * @param {Comfy.ApiProgress} ev
	 */
	onDraw(ev) {
		const promptId = ev.id;
		if (!promptId) return;

		const cbs = (ctx[PTC_UI_STATE] ??= {})[promptId] ??= (() => {
			const ptc = (ctx.delegatedCalls ??= { tool_calls: [], tool_responses: [] });

			const startTime = Date.now();

			const pct = $state("0");
			const time = $state("0");
			const currentNode = $state();
			const nodes = [];

			let blob = $state();
			let aborted = false;

			const tot = ev.tot;
			let completed = 0;
			for (let i = 0; i < tot; i++) {
				nodes.push(<div className="node"><span/></div>);
			}

			const dom = <div className="comfy-preview">
				<div className="body">
					<div className="big">
						<div className="num">{pct}<small>%</small></div>
						<div className="stats">
							<div>用时<b>{time}s</b></div>
						</div>
						<button className="btn danger-focus ri-close-line" title="取消" onClick={({target}) => {
							// 可以revolve一个过去的Promise为true来立即化。
							aborted = true;
							target.remove();
						}}/>
					</div>
					<div className="nodes">{nodes.toReversed()}</div>
				</div>
				<div className="stage busy">
					{() => unconscious(blob) ? <BlobImage src={unconscious(blob)}/> : null}
					<div className="stage-node">{currentNode}</div>
				</div>
			</div>;

			ptc.tool_calls.push({
				function: {
					name: PTC_UI_ID,
					arguments: JSON.stringify({ id: promptId })
				},
				[BY_PTC]: true
			});
			const tr = {
				time: startTime,
				success: true,
				content: "",
				[PTC_DOM]: dom
			};
			ptc.tool_responses.push(tr);

			updateMessageIf(conv);
			return (ev) => {
				time.value = ((tr.duration = Date.now() - startTime) / 1000).toFixed(1);

				if (ev.data) blob.value = ev.data;

				try {
					if (ev.fin) {
						pct.value = Math.ceil(100 * ev.fin / tot);
						for (; completed < ev.fin; completed += 1) nodes[completed].classList.add("fin");
					}
					if (ev.ntot > 1) nodes[completed].children[0].style.width = (100 * ev.nfin / ev.ntot).toFixed(0)+"%";
				} catch {}

				if (aborted) return true;
			}
		})();

		return cbs(ev);
	}
});