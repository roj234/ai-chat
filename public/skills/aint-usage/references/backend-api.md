# 后端服务协议参考

> 实现细节可能随版本变动，以当前代码为准（文件服务见 `backend/routes/file-service.js`，同步见 `src/database/syncClient.js` 与 `backend/syncServer.js`）。

## 1. 文件服务

- **基础路径**：`/api/fs`（多用户模式 `/api/v2/:userId/fs`，多用户模式禁止命令执行）。
- **请求格式**：除 `readRaw`、`thumb` 为 GET 外，其余为 JSON POST，参数与前端工具 Schema 一致。
- **安全模型**：路径严格限制在 `--workspace` 目录内（禁止路径穿越）；遵守根目录 `.ignore` / `.gitignore`（被忽略路径返回 403）；命令执行仅在 `--workspace` 模式启用。
- `writeRaw` 可检查 `If-Unmodified-Since`。
- **支持的操作**：`read`、`readRaw`（支持分片下载）、`write`、`writeRaw`（支持分片上传）、`append`、`appendRaw`、`patch`、`edit`、`atomicEdit`、`mkdir`、`copy`、`delete`、`stat`、`list`、`thumb`、`event`、`grep`等。
- **环境信息端点**（仅允许命令执行时注册）：
  `GET /api/fs/env` → `{ "programs": "os: Linux\nshell: bash\n...", "location": "/path/to/workspace/" }`。
  其余命令接口（`spawn` / `shell` / `kill` / `feed`）见 `plugins/agent/RemoteFSShell.js`。

---

## 2. 数据库服务（`/api/v2/:userId`）

### 认证与交互式登录
若 `config.js` 中 `INTERACTIVE_LOGIN = true`，除 `/login` 和 Blob 下载外均需携带请求头：
`Authorization: Bearer <pat-token>`

登录配对流程：
1. 客户端调用 `POST /api/v2/:userId/login?desc=设备描述`，接收 SSE：`data: {"code":"123456"}`。
2. 服务端控制台打印配对请求（IP、UA、设备描述），管理员输入 `/accept 123456` 或 `/deny 123456 [原因]`（60 秒超时自动拒绝）。
3. 批准后 SSE 推送 `data: {"token":"<pat-token>"}` 与 `[DONE]`。

### 批量事务请求
`POST /api/v2/:userId/batch`
- 请求体为 `[操作名, 参数]` 数组，响应为一一对应的结果数组。
- 部分失败仍返回 HTTP 200，失败项为 `{ "error": "..." }`。
- 所有 `upsert` 支持 `@roj234/shared/objects` 的 diff/patch 格式（`$: "="` 表示全量替换）。
- 同一批次按顺序执行（不是原子事务），失败的 upsert 不会提供 ID，也不会复用上一次同类操作的 ID。`message/upsert` 省略 `owner` 时取前一个 `conversation/upsert` 的 `id`；`log/insert` 省略 `id` 时取前一个 `message/upsert` 的 `id`。

| 分类 | 操作名 | 参数 | 返回值 / 说明 |
|------|--------|------|---------------|
| 对话 | `conversations` | `timestamp?` | `{id, title, time}[]`；无变更返回 `{"error":{"status":304}}` |
| 对话 | `conversation` | `[id, timestamp?]` | 单个对话元数据 |
| 对话 | `conversation/upsert` | `{id?, title?, time?, ...data}` | `id`（number） |
| 对话 | `conversation/delete` | `id` | `boolean`（连带删除消息） |
| 消息 | `messages` | `conversationId` | `Message[]`（按 ID 排序，system 优先） |
| 消息 | `message/upsert` | `{id?, owner, content, time?, ...data}` | `id`（number） |
| 消息 | `message/delete` | `id` | `ownerId` 或 `false` |
| KV | `kv` / `kv/set` / `kv/delete` | `key` / `[key, value]` / `key` | `any` / `true` / `boolean` |
| KVS | `kvs` / `kvs/values` | `type`（`kvs/values` 支持 `"*"`） | `{name}[]` / `{type, name, data}[]`（用于预设/角色卡/世界书） |
| KVS | `kvs/value` / `kvs/upsert` / `kvs/delete` | `[type, name]` / `{type, name, ...data}` / `[type, name]` | 记录 / `true` / `boolean` |
| 日志 | `log` / `log/by-rowid` / `log/insert` | `id` / `rowid` / `{id, time?, ...data}` | 日志对象 / `boolean` |
| 日志 | `logs` | `[start?, end?, lastRow?]` | 最多 5000 条（不含 `request_id`、`usage`），`lastRow` 分页 |
| Blob | `blob` / `blob/del` | `[hash, name?]` / `hash`（base64url） | `{name, type, size, lastModified}` / `boolean` |
| 系统 | `sync` / `version` | `null` | WebSocket URL / `[PROTOCOL_VERSION, MAX_UPLOAD_SIZE]` |

### 独立端点
- `DELETE /api/v2/:userId/database`：数据库维护（通过 `LOG_HOOK` 清理日志、移除冗余字段、执行 `VACUUM` 与 `WAL checkpoint`）。
- `POST /api/v2/:userId/database/fetch`：从支持的 API 拉取计费数据回填日志（当前仅 ZenMux，需 `data/zenmux-token.txt`），返回 `{ "updated": N }`。
- `GET /api/v2/:userId/search?keyword=...&mode=...&limit=50`：
  - `mode` 可选 `"semantic"` / `"keyword"` / 省略（混合）；`limit` ≤ 100。
  - 返回匹配的对话及消息数组，语义搜索结果带 `cossim` 字段。

---

## 3. WebSocket 同步、压缩与错误格式

- **HTTP 编码与压缩**：客户端同时发送 `Accept: application/vnd.msgpack` 且 `x-sv` 匹配服务端 `msgpack_schema_version`（定义在 `common/wire-compression-schema.js`）时启用 Msgpack；参考服务端支持 Gzip / Brotli。
- **WebSocket 同步**：`ws://host:port/api/sync?u=<userId>&t=<pat-token>`，连接后收到 `SYNC_INIT`；编码同样支持 JSON 与 Msgpack，根据其 sync 请求的 Accept 和版本号决定，单包上限 64KB。
- **统一错误格式**：`{ "error": "错误描述" }`。
