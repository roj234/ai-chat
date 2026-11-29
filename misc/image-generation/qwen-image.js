// Qwen-Image 本地 CLI (ComfyUI)
import {comfy, NodeGraph, progressUI, randomSeed, waitTask} from "comfy";
import {parseArgs} from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createPromptEnhancer} from './pe.js';

// res_2s or er_sde
const PRESETS = {
	draft:    {steps: 8,  sampler: 'res_2m', scheduler: 'bong_tangent'},
	standard: {steps: 16, sampler: 'res_2m', scheduler: 'bong_tangent'},
	best:     {steps: 12, sampler: 'res_2s', scheduler: 'bong_tangent'},
	official: {steps: 25, sampler: 'euler',  scheduler: 'beta'},
};

const HELP = `Qwen-Image CLI (Local)

用法:
  node ${process.argv[1]} -p "<提示词>" [options]

必填:
  -p, --prompt "<文本>"     提示词或编辑指令
                           Lora 直接写 "<lora:名称:强度>"

注1: 该模型支持生成/编辑透明像素，无论是否开启PE；提示词写"保留<image1>中的人，把背景改成透明"即可
注2: 为了速度，参考图会被降采样到 1024x
注3: 过短的提示词或 tag soup 可能需要增加 CFG 到 2 或 3
注4: 你甚至可以直接在图上物理圈出区域，然后"把红色区域里的夹克换掉"；如果圈的颜色意外出现在结果里，就在提示词里同时写明你想要的颜色。
注5: Lora 直接写在提示词里 "<lora:名称:强度>"

可选:
  -r, --ref-image <path>   参考图，最多 10 张，用 <image1...10> 引用
  --preset <name>          质量预设：draft(8) standard(16, 默认) best(24) official(25)
  --size <W*H>             输出尺寸，默认 1024*1024
                           建议关闭 PE 时使用
  --edge-length <mp>       相对像素量，默认 1 (约等于 1024²)，范围 0.5-2；
                           建议开启 PE 时使用，并将长宽比写进提示词 (如 "16:9 宽幅")

  --prompt-enhance         启用提示词改写
  -o, --output-dir <dir>   输出目录，默认 ./out

  --negative "<文本>"      负面提示词；通常不需要
  --cfg <float>            覆盖 CFG scale；默认：提供 negative 时为 2，否则 1。建议 2-4
  --seed <int>             固定种子。不建议固定。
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
			'ref-image': {type: 'string', short: 'r', multiple: true},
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

	const refImages = values['ref-image'] ?? [];
	if (refImages.length > 10) {
		console.error('参考图最多 10 张');
		return 2;
	}

	let opt = {
		prompt: values.prompt,
		size: promptEnhance ? undefined : values.size,
		pe_size: promptEnhance ? edgeLength : undefined,
		seed: toInt(values.seed, 'seed'),
		cfg: toNum(values.cfg, 'cfg') ?? (values.negative ? 2 : 1),
		n: toInt(values.count, 'count'),
		negative_prompt: values.negative,
		prompt_enhance: promptEnhance,
		saveDir: values['output-dir'] ?? './out',
	};
	for (const k of Object.keys(opt)) if (opt[k] === undefined) delete opt[k];

	if (refImages.length) {
		try {
			opt.ref_images = await Promise.all(refImages.map(p => fs.readFile(p)));
		} catch (e) {
			console.error(`读参考图失败`,e);
			return 2;
		}
	}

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
	if (!files.length) return;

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
		ref_images,
		saveDir = './out',
		...rest
	} = opt;

	const imageCount = ref_images?.length || 0;
	if (imageCount > 5 && rest.prompt_enhance) throw new DOMException("PE最多5张参考图");
	if (imageCount > 10) throw new DOMException("最多10张参考图");

	rest.seed ??= randomSeed();

	for (const key of Object.keys(rest)) {
		const map = OPTIONS[key];
		if (!map) throw new DOMException("未知参数 "+key);
		graph.set(map[0], map[1], key === 'prompt_enhance' ? !rest[key] : rest[key]);
	}

	const client = comfy(server);

	graph.disable('Image Edit', imageCount === 0);
	if (imageCount) {
		let len = Math.min(imageCount, 5);
		for (let i = 0; i < len; i++) {
			const fileId = await client.upload(ref_images[i], 'qwen21-'+i);
			graph.set(`image${i+1}`, 'image', fileId);
		}
		for (let i = len; i < 5; i++) {
			graph.disable(`image${i+1}`, true);
		}
		if (imageCount > 5) {
			const target = graph.find('TextEncodeQwenImage21');
			for (let i = 5; i < imageCount; i++) {
				const fileId = await client.upload(ref_images[i], 'qwen21-'+i);
				const node = graph.node('LoadImage', {image:{value:fileId},},[{name:"IMAGE",type:"IMAGE"}]);
				graph.link(node, 0, target, 'images.image_'+(i+1));
			}
		}
	}

	const task = await client.submit(graph, progressUI(), true);

	return waitTask(task, saveDir);
}

const OPTIONS = {
	'prompt_enhance': ['NoPE', 'switch'],
	'size': ['Size', 'value'],
	'pe_size': ['EdgeLength', 'value'],
	'seed': ['Seed', 'value'],
	'sampler': ['KSampler', 'sampler_name'],
	'steps': ['KSampler', 'steps'],
	'cfg': ['KSampler', 'cfg'],
	'scheduler': ['KSampler', 'scheduler'],
	'n': ['EmptyLatentImage', 'batch_size'],
	'prompt': ['My_LoraInPrompt', 'text'],
	'ref_images_resolution': ['TextEncodeQwenImage21', 'resolution'],
	'negative_prompt': ['TextEncodeQwenImage21', 'negative_prompt']
};

const GRAPH=e=>{var t=e.group("Image Edit"),a=e.node("SaveImageAdvanced",{filename_prefix:{value:"cg/qwen21"},format:{value:"png"},"format.bit_depth":{value:"8-bit"},"format.input_color_space":{value:"sRGB"},images:{type:"IMAGE"}},[]),i=e.node("TextEncodeQwenImage21",{prompt:{type:"STRING"},negative_prompt:{value:""},resolution:{value:1024},clip:{type:"CLIP"},"images.image_1":{type:"IMAGE"},"images.image_2":{type:"IMAGE"},"images.image_3":{type:"IMAGE"},"images.image_4":{type:"IMAGE"},"images.image_5":{type:"IMAGE"},vae:{type:"VAE"}},[{name:"positive",type:"CONDITIONING"},{name:"negative",type:"CONDITIONING"}]),n=e.node("CLIPLoader",{clip_name:{value:"qwen3vl_8b_w4a8.safetensors"},type:{value:"qwen_image"},device:{value:"default"}},[{name:"CLIP",type:"CLIP"}]),o=e.node("VAELoader",{vae_name:{value:"texture_fix_vae_for_qwen_image_2.1_bf16.safetensors"}},[{name:"VAE",type:"VAE"}]),r=e.node("EmptyLatentImage",{width:{type:"INT"},height:{type:"INT"},batch_size:{value:1}},[{name:"LATENT",type:"LATENT"}]),s=e.node("VAEDecode",{samples:{type:"LATENT"},vae:{type:"VAE"}},[{name:"IMAGE",type:"IMAGE"}]),l=e.node("LoadImage",{image:{value:""},upload:{value:"image"}},[{name:"IMAGE",type:"IMAGE"}],{name:"image1",groups:[t]}),h=e.node("PrimitiveInt",{value:{value:42},fixed:{value:"increment"}},[{name:"INT",type:"INT"}],{name:"Seed"}),d=e.node("PrimitiveFloat",{value:{value:1}},[{name:"FLOAT",type:"FLOAT"}],{name:"EdgeLength"}),p=createPromptEnhancer(e),m=e.node("My_FunctionNode",{code:{value:`_d = json.loads(input)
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
`},manage_in:{value:null},manage_out:{value:null},_output_names:{value:"prompt,width,height"},input:{type:"STRING"},megapixels:{type:"FLOAT"},in_width:{type:"INT"},in_height:{type:"INT"}},[{name:"prompt",type:"STRING"},{name:"width",type:"INT"},{name:"height",type:"INT"}]),g=e.node("UNETLoader",{unet_name:{value:"qwen_image_2.1_int8_convrot.safetensors"},weight_dtype:{value:"default"}},[{name:"MODEL",type:"MODEL"}]),u=e.node("GetImageSize",{image:{type:"IMAGE"}},[{name:"width",type:"INT"},{name:"height",type:"INT"}],{groups:[t]}),c=e.node("My_LoraInPrompt",{text:{value:""},model:{type:"MODEL"},clip:{type:"CLIP"}},[{name:"model",type:"MODEL"},{name:"clip",type:"CLIP"},{name:"clean_text",type:"STRING"}]),y=e.node("QwenImage21Cache",{device:{value:"auto"},dtype:{value:"default"},model:{type:"MODEL"}},[{name:"MODEL",type:"MODEL"}]),w=e.node("BatchImagesNode",{"images.image0":{type:"IMAGE"},"images.image1":{type:"IMAGE"},"images.image2":{type:"IMAGE"},"images.image3":{type:"IMAGE"},"images.image4":{type:"IMAGE"}},[{name:"IMAGE",type:"IMAGE"}],{groups:[t]}),f=e.node("Reroute",{"":{type:"*"}},[{name:"",type:"IMAGE"}],{groups:[t]}),v=e.node("Reroute",{"":{type:"*"}},[{name:"",type:"IMAGE"}],{groups:[t]}),_=e.node("Reroute",{"":{type:"*"}},[{name:"",type:"IMAGE"}],{groups:[t]}),b=e.node("Reroute",{"":{type:"*"}},[{name:"",type:"IMAGE"}],{groups:[t]}),I=e.node("Reroute",{"":{type:"*"}},[{name:"",type:"IMAGE"}],{groups:[t]}),k=e.node("My_FunctionNode",{code:{value:`
_TRANSPARENT_RE = re.compile(
    r'(?<![不非])透明|(?<![A-Za-z])(?<!non-)(?<!not\\s)transparen[a-z]*',
    re.IGNORECASE,
)

#_CHECKER_RE = (?:(?:(?:light|pale) )?gray[ -]and[ -]white)? checker(?:board|\\b) (?:pattern)?

# By deepseek-flash
_CHECKER_RE = re.compile(
    r"""
    \\b
    (?:
        # gray-and-white / light gray and white
        (?:(?:light|pale|dark|bright|solid|pure)\\s+)?
        (?:gray|grey|black)[\\s-]*(?:and|&)[\\s-]*white
        \\s+
      |
        # white and gray / light white and gray
        (?:(?:light|pale|dark)\\s+)?
        white[\\s-]*(?:and|&)[\\s-]*(?:gray|grey)
        \\s+
    )?
    # checkerboard / checkered / chequered / checker board / checker
    (?:checker|chequer)(?:board|ed|ing|s)?\\b
    (?:[\\s-]+board\\b)?
    # 后面的尾巴：pattern / background / transparency-style / transparency preview ...
    (?:[\\s-]+(?:
        pattern|design|grid|tile|texture|style|preview|mode|mockup|template
        |background|backdrop|canvas|bg|transparency|transparent
    )){0,4}
    """,
    re.IGNORECASE | re.VERBOSE,
)

_REPL = "transparent background"

prompt = enhanced

if _TRANSPARENT_RE.search(original):
    prompt = f"This is an RGBA image with transparency. \\
{_CHECKER_RE.sub(_REPL, prompt)}\\
 The image has alpha channel and the background is transparent."
`},manage_in:{value:null},manage_out:{value:null},_output_names:{value:"prompt"},original:{type:"STRING"},enhanced:{type:"STRING"}},[{name:"prompt",type:"STRING"}],{name:"Transparent"}),E=e.node("ComfySwitchNode",{switch:{value:!0},on_false:{type:"STRING"},on_true:{type:"STRING"}},[{name:"output",type:"STRING"}],{name:"NoPE"}),T=e.node("PrimitiveString",{value:{value:"1024*1024"}},[{name:"STRING",type:"STRING"}],{name:"Size"}),N=e.node("My_FunctionNode",{code:{value:`try:
    in_width
    exists = True
except:
    exists = False

out = json.dumps({
  'rewritten_prompt': prompt,
  'user_size': user_size,
  'wh_ratio': '1:1',
  'ratio_follow': 1 if exists else None
})`},manage_in:{value:null},manage_out:{value:null},_output_names:{value:"out"},user_size:{type:"STRING"},prompt:{type:"STRING"},in_width:{type:"INT"}},[{name:"out",type:"STRING"}]),A=e.node("KSampler",{seed:{type:"INT"},control_after_generate:{value:"fixed"},steps:{value:16},cfg:{value:1},sampler_name:{value:"res_2m"},scheduler:{value:"bong_tangent"},denoise:{value:1},model:{type:"MODEL"},positive:{type:"CONDITIONING"},negative:{type:"CONDITIONING"},latent_image:{type:"LATENT"}},[{name:"LATENT",type:"LATENT"}]),G=e.node("LoadImage",{image:{value:""},upload:{value:"image"}},[{name:"IMAGE",type:"IMAGE"}],{name:"image2",groups:[t]}),R=e.node("LoadImage",{image:{value:""},upload:{value:"image"}},[{name:"IMAGE",type:"IMAGE"}],{name:"image3",groups:[t]}),M=e.node("LoadImage",{image:{value:""},upload:{value:"image"}},[{name:"IMAGE",type:"IMAGE"}],{name:"image4",groups:[t]}),t=e.node("LoadImage",{image:{value:""},upload:{value:"image"}},[{name:"IMAGE",type:"IMAGE"}],{name:"image5",groups:[t]});e.link(n,0,c,"clip"),e.link(o,0,s,"vae"),e.link(o,0,i,"vae"),e.link(l,0,f,""),e.link(h,0,p,"seed"),e.link(h,0,A,"seed"),e.link(d,0,m,"megapixels"),e.link(g,0,c,"model"),e.link(T,0,N,"user_size"),e.link(G,0,v,""),e.link(R,0,I,""),e.link(M,0,b,""),e.link(t,0,_,""),e.link(f,0,u,"image"),e.link(f,0,w,"images.image0"),e.link(f,0,i,"images.image_1"),e.link(c,2,p,"prompt"),e.link(c,0,y,"model"),e.link(c,2,k,"original"),e.link(c,2,N,"prompt"),e.link(c,1,i,"clip"),e.link(v,0,w,"images.image1"),e.link(v,0,i,"images.image_2"),e.link(I,0,w,"images.image2"),e.link(I,0,i,"images.image_3"),e.link(b,0,w,"images.image3"),e.link(b,0,i,"images.image_4"),e.link(_,0,w,"images.image4"),e.link(_,0,i,"images.image_5"),e.link(u,0,m,"in_width"),e.link(u,1,m,"in_height"),e.link(u,0,N,"in_width"),e.link(y,0,A,"model"),e.link(w,0,p,"images"),e.link(N,0,E,"on_true"),e.link(p,0,E,"on_false"),e.link(E,0,m,"input"),e.link(m,1,r,"width"),e.link(m,2,r,"height"),e.link(m,0,k,"enhanced"),e.link(r,0,A,"latent_image"),e.link(k,0,i,"prompt"),e.link(i,0,A,"positive"),e.link(i,1,A,"negative"),e.link(A,0,s,"samples"),e.link(s,0,a,"images")};

if (import.meta.main) {
	process.exitCode = await main();
}