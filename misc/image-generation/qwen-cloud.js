// Qwen-Image CLI (Alibaba)
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';

/* ===================== 配置 ===================== */
const ENDPOINTS = {
  cn:   'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
  intl: 'https://dashscope-intl.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation'
};

const MIME_MAP = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
  webp: 'image/webp', bmp: 'image/bmp', gif: 'image/gif',
  tif: 'image/tiff', tiff: 'image/tiff'
};

/* ===================== 工具 ===================== */
function log(msg, type = 'info') {
  const t = new Date().toLocaleTimeString();
  const prefix = { info: 'ℹ', ok: '✓', err: '✗', warn: '!' }[type] || '·';
  console.log(`[${t}] ${prefix} ${msg}`);
}

function parseArgs(argv) {
  const opts = { refImages: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`参数 ${a} 缺少值`);
      return argv[++i];
    };
    switch (a) {
      case '-h': case '--help':        opts.help = true; break;
      case '--model':                  opts.model = next(); break;
      case '--mode':                   opts.mode = next(); break;
      case '-p': case '--prompt':      opts.prompt = next(); break;
      case '--negative':               opts.negative = next(); break;
      case '--ref-image':              opts.refImages.push(next()); break;
      case '--size':                    opts.size = next(); break;
      //case '--n':                       opts.n = parseInt(next(), 10); break;
      case '--seed':                    opts.seed = parseInt(next(), 10); break;
      case '--prompt-extend':          opts.promptExtend = next() !== 'false'; break;
      case '--prompt-extend-mode':      opts.promptExtendMode = next(); break;
      case '--enable-thinking':         opts.enableThinking = next() !== 'false'; break;
      case '--watermark':               opts.watermark = next() === 'true'; break;
      case '--output-dir': case '-o':   opts.outputDir = next(); break;
      case '--name':                    opts.name = next(); break;
      case '--jobs':                    opts.jobs = next(); break;
      case '--concurrency':             opts.concurrency = parseInt(next(), 10); break;
      default:
        throw new Error(`未知参数: ${a} (使用 --help 查看完整列表)`);
    }
  }
  return opts;
}

function printHelp() {
  console.log(`
Qwen-Image CLI (Cloud)

用法:
  node ${process.argv[1]} -p "<提示词>" [options]

必填:
  环境变量 DASHSCOPE_API_KEY。 ${apiKey?"(已配置)":"(尚未配置)"}
  -p, --prompt "<文本>"       提示词或编辑指令。

可选:
  环境变量 DASHSCOPE_API_REGION 接入区域
                          cn (默认) -> dashscope.aliyuncs.com
                          intl     -> dashscope-intl.aliyuncs.com
  --model <name>          qwen-image-3.0-pro (质量最佳)
                          qwen-image-3.0     (默认，兼顾质量与速度)
                          qwen-image-2.1     (支持透明图，有本地版)
  --negative "<文本>"     反向提示词（建议留空）
  --ref-image <path|url>  参考图，支持本地文件路径或 http(s) URL
                          最多 5 张，单图 ≤10MB，建议宽高 384-2048px
  --size <W*H>            输出尺寸，如 1024*1024；
                          范围 512×512 至 2048×2048，宽高比 1:8 ~ 8:1
  --prompt-extend <bool>  提示词改写，默认 true
  --prompt-extend-mode direct|agent   DPE(通用) / APE(更精细，不支持参考)
  --enable-thinking <bool>  提示词改写启用思考，默认 true

  -o, --output-dir <dir>  输出目录，默认 ./out
  --name <str>            输出文件名（不含扩展名）；
                          缺省为 qwen-image-<时间戳>-<序号>
  --jobs <file.json>      批量模式：JSON 数组，每个元素是一个任务对象，
                          字段使用命令行参数的 camelCase，如 outputDir，job 内字段优先，
                          命令行参数作为 job 的默认值
  --concurrency <1-6>     批量模式并发数，默认 3
`);
}

async function fileToDataURL(filePath) {
  const buf = await readFile(filePath);
  const ext = path.extname(filePath).slice(1).toLowerCase();
  const mime = MIME_MAP[ext] || 'application/octet-stream';
  return `data:${mime};base64,${buf.toString('base64')}`;
}

/* ===================== 构建请求体 ===================== */
async function buildRequestBody(opts) {
  const model = opts.model || 'qwen-image-3.0';
  const prompt = opts.prompt?.trim();
  if (!prompt) throw new Error('请填写提示词 (--prompt)');
  const negative = (opts.negative || '').trim();
  const n = Math.max(1, Math.min(6, opts.n || 1));

  const content = [];
  if (opts.refImages.length > 5) throw new Error('参考图最多 5 张');
  for (const ref of opts.refImages) {
    if (/^https?:\/\//i.test(ref)) {
      content.push({ image: ref });
    } else {
      const dataUrl = await fileToDataURL(ref);
      content.push({ image: dataUrl });
    }
  }
  content.push({ text: prompt });

  const promptExtend = opts.promptExtend !== false;
  const promptExtendMode = opts.promptExtendMode || 'direct';
  const enableThinking = opts.enableThinking !== false;
  const watermark = opts.watermark === true;

  const parameters = { prompt_extend: promptExtend };
  if (promptExtend) parameters.prompt_extend_mode = promptExtendMode;
  if (enableThinking && promptExtend) parameters.enable_thinking = enableThinking;
  //if (n > 1) parameters.n = n;
  if (opts.size) parameters.size = opts.size;
  if (negative) parameters.negative_prompt = negative;
  if (opts.seed !== undefined && !Number.isNaN(opts.seed)) parameters.seed = opts.seed;
  parameters.watermark = watermark;

  return {
    model,
    input: { messages: [{ role: 'user', content }] },
    parameters
  };
}

/* ===================== 下载图像 ===================== */
async function downloadImage(url, destPath) {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`下载失败 HTTP ${resp.status}`);
  const buf = new Uint8Array(await resp.arrayBuffer());
  await writeFile(destPath, buf, { transfer: true });
  return buf.length;
}

function guessExt(url) {
  const m = url.match(/\.(png|jpe?g|webp|bmp|gif|tiff?)(\?|#|$)/i);
  return m ? m[1].toLowerCase().replace('jpeg', 'jpg') : 'png';
}

const apiKey = process.env.DASHSCOPE_API_KEY;
const region = process.env.DASHSCOPE_API_REGION || 'cn';

/* ===================== 单任务执行 ===================== */
async function runJob(opts, tag = '') {
  const prefix = tag ? `[${tag}] ` : '';
  const endpoint = ENDPOINTS[region];
  if (!endpoint) { log(`${prefix}无效区域: ${region} (cn 或 intl)`, 'err'); return []; }

  let body;
  try {
    body = await buildRequestBody(opts);
  } catch (err) {
    log(`${prefix}参数错误: ` + err.message, 'err');
    return [];
  }

  const outputDir = opts.outputDir || './out';
  await mkdir(outputDir, { recursive: true });

  log(`${prefix}开始请求`);

  const t0 = Date.now();
  let resp, data;
  try {
    resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + apiKey
      },
      body: JSON.stringify(body)
    });
  } catch (err) {
    log(`${prefix}网络错误: ` + (err?.message || err), 'err');
    return [];
  }

  const text = await resp.text();
  try { data = JSON.parse(text); } catch (_) { data = { raw: text }; }

  if (!resp.ok) {
    const errMsg =
      data?.message ||
      data?.errors?.[0]?.message ||
      data?.error?.message ||
      ('HTTP ' + resp.status);
    log(`${prefix}请求失败: ` + errMsg, 'err');
    return [];
  }

  log(`${prefix}请求成功 (${Date.now() - t0}ms) request_id=${data.request_id || '-'}`, 'ok');

  const choices = data?.output?.choices || [];
  const images = [];
  for (const c of choices) {
    const content = c?.message?.content || [];
    for (const item of content) if (item.image) images.push(item.image);
  }

  if (images.length === 0) {
    console.log(`${prefix}--- Response ---`);
    console.log(JSON.stringify(data, null, 2));
    console.log(`${prefix}--- End ---`);
    log(`${prefix}响应中未找到图像`, 'warn');
    return [];
  }

  log(`${prefix}共返回 ${images.length} 张图像，下载到 ${outputDir}/`, 'info');
  const stamp = Date.now();
  const saved = await Promise.all(images.map(async (url, i) => {
    try {
      const ext = guessExt(url);
      const fileName = opts.name
        ? (images.length > 1 ? `${opts.name}-${i + 1}.${ext}` : `${opts.name}.${ext}`)
        : `qwen-image-${stamp}-${i + 1}.${ext}`;
      const dest = path.join(outputDir, fileName);
      const size = await downloadImage(url, dest);
      log(`${prefix}已保存 [${i + 1}/${images.length}] ${dest} (${(size / 1024).toFixed(1)} KB)`, 'ok');
      return dest;
    } catch (err) {
      log(`${prefix}下载第 ${i + 1} 张失败: ${err.message}`, 'err');
      console.log(`${prefix}  URL: ${url}`);
      return null;
    }
  }));
  const ok = saved.filter(Boolean);
  log(`${prefix}完成 ✨ ${ok.length}/${images.length} 张`, 'ok');
  return ok;
}

/* ===================== 主流程 ===================== */
async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message + '\n');
    printHelp();
    return;
  }
  if (opts.help || process.argv.length <= 2) { printHelp(); return; }
  if (!apiKey) { printHelp(); return; }

  // 批量模式：--jobs <file.json>，job 字段优先，CLI 其余参数作默认值
  if (opts.jobs) {
    let jobs;
    try {
      jobs = JSON.parse(await readFile(opts.jobs, 'utf8'));
      if (!Array.isArray(jobs) || jobs.length === 0) throw new Error('jobs 文件必须是非空 JSON 数组');
    } catch (err) {
      log('读取 jobs 失败: ' + err.message, 'err');
      return;
    }
    const concurrency = Math.max(1, Math.min(6, opts.concurrency || 3));
    log(`批量模式：${jobs.length} 个任务，并发 ${concurrency}`);
    const { jobs: _omit, concurrency: _omit2, ...base } = opts;
    let cursor = 0;
    const worker = async () => {
      while (cursor < jobs.length) {
        const i = cursor++;
        const job = { ...base, ...jobs[i] };
        try {
          await runJob(job, `job${i + 1}/${jobs.length}`);
        } catch (err) {
          log(`[job${i + 1}/${jobs.length}] 未捕获错误: ${err.message}`, 'err');
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
    log('批量完成 ✨', 'ok');
    return;
  }

  await runJob(opts);
}

await main();
