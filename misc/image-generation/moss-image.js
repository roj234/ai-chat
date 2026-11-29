// MOSS-Image 本地 CLI (ComfyUI)
import {comfy, NodeGraph, progressUI, randomSeed, waitTask} from "comfy";
import {parseArgs} from 'node:util';
import path from 'node:path';
import {createPromptEnhancer} from './pe.js';

const PRESETS = {
	lightning: {steps:  4, sampler:  'euler', scheduler: 'simple', cfg: 1},
	standard:  {steps: 16, sampler: 'res_2m', scheduler: 'bong_tangent', cfg: 3},
	official:  {steps: 50, sampler:  'euler', scheduler: 'simple', cfg: 3},
};

const HELP = `MOSS-Image CLI (Local)

用法:
  node ${process.argv[1]} -p "<提示词>" [options]

必填:
  -p, --prompt "<文本>"     提示词
                           Lora 直接写 "<lora:名称:强度>"

注: 该模型可以按绝对像素控制元素在图中的位置
查看 references/moss-image-prompt.md 获取指南

可选:
  --preset <name>          质量预设：lightning(4) standard(16, 默认) official(50)
  --size <W*H>             输出尺寸，默认 1024*1024
                           建议关闭 PE 时使用
  --edge-length <mp>       相对像素量，默认 1 (约等于 1024²)，范围 0.5-2；
                           建议开启 PE 时使用，并将长宽比写进提示词 (如 "16:9 宽幅")

  --prompt-enhance         启用提示词改写
  -o, --output-dir <dir>   输出目录，默认 ./out

  --negative "<文本>"      覆盖负面提示词 (默认："nsfw, worst quality, bad anatomy, watermark, jpeg artifact")
  --cfg <float>            覆盖 CFG scale；默认3，短prompt可调至6
  --seed <int>             固定种子。
  -n, --count <int>        batch_size；默认 1

  -h, --help               显示本帮助
`;

const toInt = (v, name) => {
	if (v === undefined) return undefined;
	const n = Number(v);
	if (!Number.isInteger(n)) throw new Error(`--${name} 需要整数，收到: ${v}`);
	return n;
};

const toNum = (v, name) => {
	if (v === undefined) return undefined;
	const n = Number(v);
	if (!Number.isFinite(n)) throw new Error(`--${name} 需要数字，收到: ${v}`);
	return n;
};

const main = async () => {
	let {values} = parseArgs({
		allowPositionals: false,
		options: {
			prompt: {type: 'string', short: 'p'},
			preset: {type: 'string'},
			size: {type: 'string'},
			'edge-length': {type: 'string'},
			seed: {type: 'string'},
			cfg: {type: 'string'},
			count: {type: 'string', short: 'n'},
			negative: {type: 'string'},
			'prompt-enhance': {type: 'boolean'},
			'output-dir': {type: 'string', short: 'o'},
			help: {type: 'boolean', short: 'h'},
		},
	});

	if (values.help) {
		console.log(HELP);
		return 0;
	}

	if (!values.prompt) {
		console.log(HELP);
		return 2;
	}

	const preset = values.preset ?? 'standard';
	if (!PRESETS[preset]) {
		console.error(`未知 preset: ${preset}，可选 ${Object.keys(PRESETS).join(' / ')}`);
		return 2;
	}

	if (values.size && !/^\d+\*\d+$/.test(values.size)) {
		console.error(`--size 格式应为 W*H，如 1024*1024，收到: ${values.size}`);
		return 2;
	}

	let promptEnhance = values['prompt-enhance'];
	let edgeLength = toNum(values['edge-length'], 'edge-length');

	if (edgeLength !== undefined && (edgeLength < 0.5 || edgeLength > 2)) {
		console.error(`--edge-length 范围 0.5-2 (百万像素)，收到: ${edgeLength}`);
		return 2;
	}

	// size 与 edge-length 分属两条路径：PE 关走 Size，PE 开走 EdgeLength
	if (promptEnhance && values.size && !edgeLength) {
		const [a, b] = values.size.split('*').map(s=>parseInt(s,10));
		edgeLength = Math.round(a * b / 1048576);
		values.prompt += "\n\nImage Size: "+values.size;
	}
	if (!promptEnhance && edgeLength && !values.size) {
		const px = Math.round(edgeLength * 1024);
		values.size = px + '*' + px;
	}

	let opt = {
		prompt:
			`<lora:moss_sft_destripe_top64_bf16.safetensors:1.5>`
			+ (preset === 'lightning'
				? '<lora:moss_sft_4step_rank_64_lora_comfyui.safetensors:1>'
				: '')
			+ values.prompt,
		size: promptEnhance ? undefined : values.size,
		pe_size: promptEnhance ? edgeLength : undefined,
		seed: toInt(values.seed, 'seed'),
		cfg: toNum(values.cfg, 'cfg'),
		n: toInt(values.count, 'count'),
		negative_prompt: values.negative,
		prompt_enhance: promptEnhance,
		saveDir: values['output-dir'] ?? './out',
	};
	for (const k of Object.keys(opt)) if (opt[k] === undefined) delete opt[k];

	const t0 = Date.now();
	let files;
	try {
		files = await draw({
			...PRESETS[preset],
			...opt,
		});
	} catch (e) {
		console.error('生成失败',e);
		return 1;
	}

	const outDir = path.resolve(opt.saveDir);
	const elapsed = Number(((Date.now() - t0) / 1000).toFixed(1));

	for (const f of files) console.log(path.join(outDir, f.name)+": "+f.size+"B");
	console.info(`完成 ${files.length} 张，耗时 ${elapsed}s`);
	return 0;
};

export const draw = async opt => {
	const graph = new NodeGraph(GRAPH);

	const {
		server = process.env.COMFY_BASE_URL || 'http://localhost:8188',
		saveDir = './out',
		...rest
	} = opt;

	rest.seed ??= randomSeed();

	for (const key of Object.keys(rest)) {
		const map = OPTIONS[key];
		if (!map) throw new DOMException("未知参数 "+key);
		graph.set(map[0], map[1], key === 'prompt_enhance' ? !rest[key] : rest[key]);
	}

	const client = comfy(server);
	const task = await client.submit(graph, progressUI(), true);
	return waitTask(task, saveDir);
}

const OPTIONS = {
	'prompt_enhance': ['Bypass to use PE', 'switch'],
	'size': ['Size (No PE)', 'value'],
	'pe_size': ['EdgeLength (PE)', 'value'],
	'seed': ['Seed', 'value'],
	'sampler': ['KSampler', 'sampler_name'],
	'steps': ['KSampler', 'steps'],
	'cfg': ['KSampler', 'cfg'],
	'scheduler': ['KSampler', 'scheduler'],
	'n': ['EmptyLatentImage', 'batch_size'],
	'prompt': ['My_LoraInPrompt', 'text'],
	'negative_prompt': ['Negative Prompt', 'text']
};


const GRAPH=e=>{var t=e.node("SaveImageAdvanced",{filename_prefix:{value:"cg/moss"},format:{value:"png"},"format.bit_depth":{value:"8-bit"},"format.input_color_space":{value:"sRGB"},images:{type:"IMAGE"}},[]),a=e.node("VAELoader",{vae_name:{value:"moss_image_vae_bf16.safetensors"}},[{name:"VAE",type:"VAE"}]),i=e.node("EmptyLatentImage",{width:{type:"INT"},height:{type:"INT"},batch_size:{value:1}},[{name:"LATENT",type:"LATENT"}]),n=e.node("VAEDecode",{samples:{type:"LATENT"},vae:{type:"VAE"}},[{name:"IMAGE",type:"IMAGE"}]),o=e.node("PrimitiveInt",{value:{value:42},fixed:{value:"fixed"}},[{name:"INT",type:"INT"}],{name:"Seed"}),r=e.node("PrimitiveFloat",{value:{value:1}},[{name:"FLOAT",type:"FLOAT"}],{name:"EdgeLength (PE)"}),s=createPromptEnhancer(e),l=e.node("My_FunctionNode",{code:{value:`_d = json.loads(input)
prompt = _d["rewritten_prompt"]

WH_RATIO_TO_SIZE = {
    "1:1": (2048, 2048), "4:3": (2400, 1792), "3:4": (1792, 2400),
    "3:2": (2528, 1696), "2:3": (1696, 2528), "16:9": (2752, 1536),
    "9:16": (1536, 2752),
}

ratio = _d.get("ratio_follow")
if ratio is not None:
  _d["wh_ratio"] = str(in_width)+':'+str(in_height)

wh = WH_RATIO_TO_SIZE.get(_d["wh_ratio"])
if wh is not None:
  _scale = megapixels / 2.0
  width = round(wh[0] * _scale / 32) * 32
  height = round(wh[1] * _scale / 32) * 32
else:
  _rw, _rh = map(float, _d["wh_ratio"].split(":"))
  _area = megapixels * 1_048_576
  width  = round(math.sqrt(_area * _rw / _rh) / 32) * 32
  height = round(math.sqrt(_area * _rh / _rw) / 32) * 32

size = _d.get("user_size")
if size is not None:
  width, height = size.split('*')
  width = int(width)
  height = int(height)
`},manage_in:{value:null},manage_out:{value:null},_output_names:{value:"prompt,width,height"},in_width:{value:0},in_height:{value:0},input:{type:"STRING"},megapixels:{type:"FLOAT"}},[{name:"prompt",type:"STRING"},{name:"width",type:"INT"},{name:"height",type:"INT"}]),h=e.node("My_LoraInPrompt",{text:{value:""},model:{type:"MODEL"},clip:{type:"CLIP"}},[{name:"model",type:"MODEL"},{name:"clip",type:"CLIP"},{name:"clean_text",type:"STRING"}]),d=e.node("ComfySwitchNode",{switch:{value:!0},on_false:{type:"STRING"},on_true:{type:"STRING"}},[{name:"output",type:"STRING"}],{name:"Bypass to use PE"}),c=e.node("PrimitiveString",{value:{value:"1024*1024"}},[{name:"STRING",type:"STRING"}],{name:"Size (No PE)"}),u=e.node("My_FunctionNode",{code:{value:`
out = json.dumps({
  'rewritten_prompt': prompt,
  'user_size': user_size,
  'wh_ratio': '1:1',
  'ratio_follow': None
})`},manage_in:{value:null},manage_out:{value:null},_output_names:{value:"out"},in_width:{value:0},user_size:{type:"STRING"},prompt:{type:"STRING"}},[{name:"out",type:"STRING"}]),p=e.node("MOSSImageUNETLoader",{unet_name:{value:"moss_image_sft_int8_convrot.safetensors"},weight_dtype:{value:"default"}},[{name:"MODEL",type:"MODEL"}]),g=(e.node("MOSSImageCLIPLoader",{clip_name:{value:"qwen3.5_9b_moss_image_sft_w4a8_gptq.safetensors"},device:{value:"default"}},[]),e.node("MOSSImageCLIPLoader",{clip_name:{value:"qwen3.5_9b_moss_image_sft_w4a8_gptq.safetensors"},device:{value:"default"}},[{name:"CLIP",type:"CLIP"}])),m=e.node("ModelSamplingSD3",{shift:{value:5},model:{type:"MODEL"}},[{name:"MODEL",type:"MODEL"}],{name:"Official Flow sigma shift"}),f=e.node("SkipLayerGuidanceDiTSimple",{double_layers:{value:""},single_layers:{value:"22"},start_percent:{value:0},end_percent:{value:1},model:{type:"MODEL"}},[{name:"MODEL",type:"MODEL"}],{name:"Uncond skip (empty = off)"}),y=e.node("CLIPTextEncode",{text:{type:"STRING"},clip:{type:"CLIP"}},[{name:"CONDITIONING",type:"CONDITIONING"}]),w=e.node("CLIPTextEncode",{text:{value:"nsfw, worst quality, bad anatomy, watermark, jpeg artifact"},clip:{type:"CLIP"}},[{name:"CONDITIONING",type:"CONDITIONING"}],{name:"Negative Prompt"}),b=e.node("KSampler",{seed:{type:"INT"},control_after_generate:{value:"fixed"},steps:{value:16},cfg:{value:3},sampler_name:{value:"res_2m"},scheduler:{value:"bong_tangent"},denoise:{value:1},model:{type:"MODEL"},positive:{type:"CONDITIONING"},negative:{type:"CONDITIONING"},latent_image:{type:"LATENT"}},[{name:"LATENT",type:"LATENT"}]);e.link(a,0,n,"vae"),e.link(o,0,b,"seed"),e.link(r,0,l,"megapixels"),e.link(c,0,u,"user_size"),e.link(p,0,m,"model"),e.link(g,0,h,"clip"),e.link(m,0,f,"model"),e.link(f,0,h,"model"),e.link(h,2,s,"prompt"),e.link(h,2,u,"prompt"),e.link(h,1,y,"clip"),e.link(h,1,w,"clip"),e.link(h,0,b,"model"),e.link(s,0,d,"on_false"),e.link(u,0,d,"on_true"),e.link(w,0,b,"negative"),e.link(d,0,l,"input"),e.link(l,1,i,"width"),e.link(l,2,i,"height"),e.link(l,0,y,"text"),e.link(i,0,b,"latent_image"),e.link(y,0,b,"positive"),e.link(b,0,n,"samples"),e.link(n,0,t,"images")};

if (import.meta.main) {
	process.exitCode = await main();
}