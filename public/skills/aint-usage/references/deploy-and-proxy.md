# 构建、部署与 API Proxy

## 1. 开发与构建

> 普通用户可直接从 GitHub Release 下载预构建版本，无需手动编译。

### 环境要求
- **Node.js 22+**（推荐 Node 24 LTS）
- 项目初始化参考仓库的 `.github/workflows/build.yml`

### 常用命令
```bash
npm run dev           # 启动前端开发服务器 (http://localhost:5173)，自动挂载开发后端，数据目录 ./data
npm run build         # 同时构建客户端与服务端（产物位于 dist/）
npm run build:client  # 仅构建前端
npm run build:server  # 仅构建后端
npm run build:app     # 构建安卓版前端（使用 vite.app.config.js）
npm run preview       # 预览构建产物
```
首次 `npm run dev` 时，若 `backend/config.js` 不存在，会自动从 `backend/config.default.js` 复制。

### 构建期常量（`vite.config.js`）
`APP_NAME`、`APP_VERSION`、`DB_MODE`（固定 `mixed`）、`IS_ANDROID_BUILD`、`BUILD_NUMBER`。

---

## 2. 后端部署参数与环境变量

### 命令行参数
| 参数 | 说明 |
|------|------|
| `-a <addr>` | 监听地址 |
| `-p <port>` | 监听端口 |
| `-c config.js` | 配置文件路径 |
| `--data <path>` | 数据存储目录 |
| `--static dist.zip` | 静态托管 Zip / Brip 格式的前端包 |
| `--workspace <path>` | 以指定目录为根目录启动**专用文件服务**（仅此模式允许命令执行，建议在沙盒/容器中运行） |
| `--cert <path>` | 指定证书目录以启用 HTTPS |
| `--hide-user` | 在命令输出中隐藏当前用户名 |

### 环境变量
- `AINT_EXPERIMENTAL_BASH_GUARD`：启用实验性 bash guard，降低 Agent 误删目录风险（会导致所有 PowerShell 命令执行失败）。
- `AINT_AUTORESTART`：替换服务端文件后自动重启（热更新）。
- `AINT_DEBUG`：启用调试接口（查看生成请求的原始响应）。

---

## 3. API Proxy（LLM 代理）

后端将前端的 OpenAI Chat Completions 请求转发到上游 API，支持格式转换（如 `responses` 格式）、流量节省（消息引用缓存）、断线恢复、显式中止与限流。前端只需在 API 地址填 `@sse/v1`。

### 路由前缀
- 单用户：`/api/sse/v1`
- 多用户（关联数据库）：`/api/v2/:userId/sse/v1`

### 端点说明
- `GET /v1/models`：获取模型列表。
- `POST /v1/chat/completions` / `POST /v1/completions`：
  - 流式返回 `text/event-stream`，首个 chunk 携带 `resumable: { start, ft }`（开始时间与首字节时间戳，存在即支持恢复）；非流式返回 `application/json`。
- `POST /v1/resume/:id`：SSE 中断后重连恢复，后端将已收到的 delta 合并为首包返回，再继续推送后续 chunk。
- `POST /v1/abort/:id`：显式中止上游推理（断开 HTTP 连接不会自动中止上游），返回 `{ "success": true }`。
- `POST /v1/chat/completions/refs`：带消息引用缓存的对话接口，支持三种扩展 role：
  - `{ role: 'cache_new', id: string }`：标记缓存范围起点，持续到下一个 `cached` / `cache_new` / `cache_end` 或末尾。
  - `{ role: 'cached', id: string }`：引用已缓存范围。
  - `{ role: 'cache_end' }`：显式结束当前缓存范围（仅在只缓存部分消息时需要）。
  - 请求体带 `cache_only: true` 时不触发推理，返回 `201` 与 `{ new_cached: string[] }`；若引用的缓存过期，返回 `409 Conflict` 与 `{ error: 'cache_expired', hashes: string[] }`。

---

## 4. 教程：配置简易 API Key 中转站

1. 编写 `keys.conf` 定义上游 provider 与密钥（下划线开头的密钥 ID 仅限内部使用，无法外部请求）：

```text
provider ds {
	url: "https://api.deepseek.com/v1",
	# 模拟请求头
	headers: {
		"User-Agent": "deepseek-harness/0.1.5-alpha.1 (+https://github.com/deepseek-ai/deepseek-harness)"
	}
}

provider openai {
	url: "https://api.openai.com/v1",
	# 接口类型，支持 openai, responses, gemini 和 anthropic
	# 其中，gemini 通常以 v1beta 结尾
	format: 'responses',
	# responses 接口是否支持有状态会话，默认 false
	store: true
}

openai _gpt sk-xxx
ds _deepseek sk-xxx
```

> 如果没有分发、限流和自动轮换等需求，也可以不设置下划线密钥，直接使用

2. 在 `backend/config.js` 中配置分发密钥、限流与模型映射（单个模型配置多个上游时自动轮换）：

```js
/** @type {Record<string, AiChatBackend.SSEProxyTarget>} */
export const SSE_PROXY_BACKEND = AiChatAPI.parseProviderFile("keys.conf");

const externalKeys = {
	'sk-114514': {
		name: "测试",
		models: ['deepseek-pro'],
		rpm: 15,
		tpm: 1000000
	},
};

Object.assign(SSE_PROXY_BACKEND, externalKeys);

const k = (key, model) => ({ ...SSE_PROXY_BACKEND[key], model });
const DS1 = '_deepseek';

const externalModels = {
	'deepseek-flash': [k(DS1)],
	'deepseek-v4-pro': [k(DS1)],
};

/** @type {AiChatBackend.ModerationHandler} */
export const SSE_PROXY_MODERATION = AiChatAPI.advancedLLMProxy(externalKeys, externalModels);
```

> advancedLLMProxy 的第三个参数可以传入正则表达式，当提供商返回的错误命中正则时，自动禁用并轮换下一个上游  
> 目前，不支持自动启用被禁用的上游，可以修改 config.js 触发重载来恢复