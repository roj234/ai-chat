// OpenAI Image CLI
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';

/* ===================== 配置 ===================== */
const DEFAULTS = {
	baseUrl: process.env.OPENAI_IMAGE_BASE_URL || process.env.OPENAI_BASE_URL || '',
	apiKey:  process.env.OPENAI_IMAGE_API_KEY || process.env.OPENAI_API_KEY || '',
	model:   process.env.OPENAI_IMAGE_MODEL || '',
};

const MIME = {png:'image/png', jpeg:'image/jpeg', jpg:'image/jpeg', webp:'image/webp'};
const EXT  = {png:'png', jpeg:'jpg', jpg:'jpg', webp:'webp'};

const HELP = `OpenAI Image CLI

用法:
  node ${process.argv[1]} -p "<提示词>" [options]
  node ${process.argv[1]} -p "<编辑指令>" -r <参考图> [options]

环境变量:
  OPENAI_IMAGE_API_KEY  ${DEFAULTS.apiKey ? '已配置' : '未配置'}
  OPENAI_BASE_URL       当前: ${DEFAULTS.baseUrl}
  OPENAI_IMAGE_MODEL    默认模型 ${DEFAULTS.model || '无'}

必填:
  -p, --prompt "<文本>"       提示词或编辑指令

输入:
  -r, --ref-image <path>      参考图，可重复；最多 16 张
  -m, --mask <path>           局部重绘蒙版(png，透明区域=要改的地方)
                              必须与第一张参考图同尺寸
输出:
  -o, --output-dir <dir>      输出目录，默认 ./out
  --size <WxH|auto>           如 1024x1024 / 1536x1024 / 1024x1536 / auto
  --quality <q>               auto|low|medium|high
  --background <b>            auto|transparent|opaque
  --output-format <f>         png|jpeg|webp
  --output-compression <0-100> 仅 jpeg/webp 有效

模型:
  --model <name>              选择模型
  --list-models               列出可用的图像模型

  -h, --help                  显示本帮助
`;

/* ===================== 工具 ===================== */
const log = (msg, type='info') => {
	const p = {info:'ℹ', ok:'✓', err:'✗', warn:'!'}[type] || '·';
	console.log(`${p} ${msg}`);
};

class ApiError extends Error {
	constructor(status, body) {
		super(`HTTP ${status}: ${body}`);
		this.status = status;
		this.body = body;
	}
}

const toInt = (v, name) => {
	if (v === undefined) return undefined;
	const n = Number(v);
	if (!Number.isInteger(n)) throw new Error(`--${name} 需要整数，收到: ${v}`);
	return n;
};

const parseArgs = argv => {
	const o = {refImages: []};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		const next = () => {
			if (i + 1 >= argv.length) throw new Error(`参数 ${a} 缺少值`);
			return argv[++i];
		};
		switch (a) {
			case '-h': case '--help':            o.help = true; break;
			case '-p': case '--prompt':          o.prompt = next(); break;
			case '-r': case '--ref-image':       o.refImages.push(next()); break;
			case '-m': case '--mask':            o.mask = next(); break;
			case '--model':                      o.model = next(); break;
			case '--size':                       o.size = next(); break;
			case '--quality':                    o.quality = next(); break;
			case '--background':                 o.background = next(); break;
			case '--output-format':              o.outputFormat = next(); break;
			case '--output-compression':         o.outputCompression = next(); break;
			case '--moderation':                 o.moderation = next(); break;
			case '--seed':                       o.seed = next(); break;
			case '-o': case '--output-dir':      o.outputDir = next(); break;
			case '--name':                       o.name = next(); break;
			case '--base-url':                   o.baseUrl = next(); break;
			case '--api-key':                    o.apiKey = next(); break;
			case '--timeout':                    o.timeout = next(); break;
			case '--list-models':                o.listModels = true; break;
			default: throw new Error(`未知参数: ${a}`);
		}
	}
	return o;
};

/* ===================== 请求 ===================== */
function headers(o, extra = {}) {
	const h = {...extra};
	if (o.apiKey) h.Authorization = `Bearer ${o.apiKey}`;
	if (extra['Content-Type']) h['Content-Type'] = extra['Content-Type'];
	return h;
}

async function listImageModels(o) {
	const r = await fetch(`${o.baseUrl}/models`, {headers: headers(o), signal: AbortSignal.timeout(30000)});
	const txt = await r.text();
	if (!r.ok) throw new ApiError(r.status, txt.slice(0, 800));
	const j = JSON.parse(txt);
	const ids = (j.data || []).map(m => m.id);
	return ids.filter(id => /image|dall-e/i.test(id));
}


/* ===================== 保存 ===================== */
function extFromItem(item, fallback = 'png') {
	const fmt = (item?.format || item?.mime_type?.split('/')?.[1] || fallback).toLowerCase();
	return EXT[fmt] || EXT[fallback] || 'png';
}

async function saveB64(dir, name, b64, ext) {
	const file = path.join(dir, `${name}.${ext}`);
	await writeFile(file, Buffer.from(b64, 'base64'));
	return file;
}

async function saveUrl(dir, name, url, ext) {
	const r = await fetch(url, {signal: AbortSignal.timeout(180000)});
	if (!r.ok) throw new Error(`下载结果图失败: HTTP ${r.status}`);
	const buf = Buffer.from(await r.arrayBuffer());
	const realExt = extFromItem({mime_type: r.headers.get('content-type')}, ext);
	const file = path.join(dir, `${name}.${realExt}`);
	await writeFile(file, buf);
	return file;
}

/* ===================== 参数装配 ===================== */
function commonParams(o, model) {
	const p = {model, prompt: o.prompt};
	if (o.size) p.size = o.size;
	if (o.quality) p.quality = o.quality;
	if (o.background) p.background = o.background;
	if (o.outputFormat) p.output_format = o.outputFormat;
	if (o.outputCompression !== undefined) p.output_compression = o.outputCompression;
	if (o.moderation) p.moderation = o.moderation;
	if (o.seed !== undefined) p.seed = o.seed;
	return p;
}

/* ===================== 主流程 ===================== */
export const main = async (argv = process.argv.slice(2)) => {
	let opts;
	try {
		opts = parseArgs(argv);
	} catch (e) {
		console.error(`✗ ${e.message}`);
		console.log(HELP);
		return 2;
	}
	if (opts.help) { console.log(HELP); return 0; }

	const o = {
		...opts,
		baseUrl: (opts.baseUrl || DEFAULTS.baseUrl).replace(/\/+$/, ''),
		apiKey: opts.apiKey ?? DEFAULTS.apiKey,
		model: opts.model || DEFAULTS.model,
		outputDir: opts.outputDir || './out',
		timeout: toInt(opts.timeout, 'timeout') ?? 300,
		outputCompression: toInt(opts.outputCompression, 'output-compression'),
		seed: toInt(opts.seed, 'seed'),
	};

	if (opts.listModels) {
		const ids = await listImageModels(o);
		console.log(ids.join(', '));
		return 0;
	}

	if (!o.prompt?.trim()) { console.log(HELP); return 2; }
	if (o.background === 'transparent' && o.outputFormat === 'jpeg') {
		console.error('✗ background=transparent 不能配 jpeg，请用 png 或 webp'); return 2;
	}
	if (o.mask && !o.refImages.length) { console.error('✗ --mask 需要配合 -r 参考图使用'); return 2; }

	if (!o.model) {log(`未指定模型`); return 2;}

	const isEdit = o.refImages.length > 0;
	const url = `${o.baseUrl}/images/${isEdit ? 'edits' : 'generations'}`;

	/* ---- 组装请求 ---- */
	let init;
	const params = commonParams(o, o.model);

	try {
		if (isEdit) {
			const fd = new FormData();
			for (const [k, v] of Object.entries(params)) fd.append(k, String(v));
			const multi = o.refImages.length > 1;
			for (const p of o.refImages) {
				const buf = await readFile(p);
				const mime = MIME[path.extname(p).slice(1).toLowerCase()] || 'image/png';
				const name = path.basename(p);
				fd.append(multi ? 'image[]' : 'image', new Blob([buf], {type: mime}), name);
			}
			if (o.mask) {
				const buf = await readFile(o.mask);
				const mime = MIME[path.extname(o.mask).slice(1).toLowerCase()] || 'image/png';
				fd.append('mask', new Blob([buf], {type: mime}), path.basename(o.mask));
			}
			if (o.stream) fd.append('stream', 'true');
			init = {method: 'POST', headers: headers(o), body: fd};
		} else {
			init = {method: 'POST', headers: headers(o, {'Content-Type': 'application/json'}), body: JSON.stringify(params)};
		}
	} catch (e) {
		console.error(`✗ 读取输入图片失败: ${e.message}`);
		return 2;
	}

	/* ---- 发送 ---- */
	await mkdir(o.outputDir, {recursive: true});
	const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
	const prefix = o.name || `openai-image-${stamp}`;
	const t0 = Date.now();

	if (!isEdit) log(`生成中… model=${o.model} size=${o.size || '(默认)'} quality=${o.quality || '(默认)'}`);
	else log(`编辑中… model=${o.model} refs=${o.refImages.length}${o.mask ? ' +mask' : ''}`);

	let json;
	try {
		const r = await fetch(url, init);
		if (r.status > 299) throw new Error("HTTP "+r.status+'\n'+await r.text());
		json = await r.json();
	} catch (e) {
		console.error(`✗ 请求失败: ${e.message}`);
		return 1;
	}

	const items = Array.isArray(json.data) ? json.data : [];
	if (!items.length) {
		console.error(`✗ 响应里没有图像: ${JSON.stringify(json).slice(0, 500)}`);
		return 1;
	}

	/* ---- 保存 ---- */
	const t1 = Date.now();
	const files = [];
	for (const [i, item] of items.entries()) {
		const ext = extFromItem(item, (params.output_format || 'png').toLowerCase());
		const name = items.length > 1 ? `${prefix}-${i + 1}` : prefix;
		try {
			const file = item.b64_json
				? await saveB64(o.outputDir, name, item.b64_json, ext)
				: await saveUrl(o.outputDir, name, item.url, ext);
			files.push(file);
			const w = item.width ? `${item.width}×${item.height}` : '';
			log(`${file} ${w ? `${w} ` : ''}`, 'ok');
		} catch (e) {
			console.error(`✗ 保存第 ${i + 1} 张失败: ${e.message}`);
		}
	}

	if (json.usage) {
		const u = json.usage;
		const tok = u.output_tokens ?? u.total_tokens;
		console.log(`· tokens: 输入 ${u.input_tokens ?? '?'} / 输出 ${tok ?? '?'}`);
	}
	console.log(`✓ 完成 ${files.length} 张，耗时 ${((t1 - t0) / 1000).toFixed(1)}s`);
	return files.length ? 0 : 1;
};

if (import.meta.main) {
	process.exitCode = await main();
}