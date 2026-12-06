## 项目简介

**Aint** 是一个纯 Web 的多用途 AI 前端：Chat / Agent / 角色扮演（RP）等多功能合一的单体应用。

- 前端只需要浏览器（Chrome 118+，Firefox 支持有限），无需 Docker、编译或 node_modules 即可使用。
- Node 后端可选：数据库、文件服务、命令执行、WebSocket 多端同步、API 代理等；不启用后端时使用 IndexedDB + OPFS + 浏览器内 JS 沙箱。
- 构建工具兼容 Vite，读取 `vite.config.js` / `vite.app.config.js`。
- 这是一个 Monorepo，`node_modules` 在上级目录

## 目录结构

```
src/               前端主应用
  components/      UI 组件（JSX + 同名 css）
  database/        本地/云端数据库和同步服务实现
  markdown/        流式 Markdown 和语法高亮渲染器
  utils/           通用工具

  states.js        全局响应式状态中心 + EVENT_BUS
  settings.js      GLOBAL_SETTINGS 与默认系统/标题提示词
  commands.js      `/` 斜杠指令注册表
  hooks.js         UI 依赖注入挂载点（DI）

  conversation-lock.js 会话并发锁
  database.js      数据库抽象层（按 DB_MODE 选择本地/远程）
  presets.js       预设与模型列表结构

  main.js          主入口
  toolset.js       工具注册/执行、MCP、工具提示词构建
  api-request.js   LLM 请求循环
  data-exchange.js 对话导入/导出/复制
  anti-slop-sampler.js AntiSlop 采样器

  UserOnboard.js   新手引导（driver.js）
common/            前后端共享：ACL、MCPClient、ReactiveJSON、fetch/fs/glob、压缩 schema
media/             音效、供应商预设、默认提示词与介绍图
plugins/           前端插件（按需 import）
  PluginRegistry.js  插件加载
  pluginApi.js       window.Aint API接口（前端调试/扩展入口）
  agent/             文件系统抽象、文件与 Shell 工具、技能、RunJS 沙箱、AGENTS.md 注入
  chatbot/           持久对话（微信和其它平台的机器人）
  context/           主动和被动上下文压缩
  explorer/          文件管理，文件预览，终端等
  gm_kit/            适用于角色扮演和RPG的工具、自定义元素和markdown格式，以及JSON Schema输出
  managers/          附件和MCP工具管理面板
  log_viewer/        请求日志与计费面板
  persona_studio/    角色扮演（角色卡 / 世界书 / 预设）
  statistic/         会话耗时统计
  thinking_slider/   思考强度滑条
  tools/             预装工具：记忆、JSON 编辑、任务列表、子智能体、追问
  voiceInput/        录音
  search.js          消息搜索
  其余插件：DM、PresetFastSwitch、remoteControl、configSync、llamaCpp、mermaid、customBackground、session-cache 等
backend/           可选 Node 后端
  server.js        CLI 入口，解析命令行并创建服务器
  createApp.js     路由注册与数据库加载
  app.js           路由器，处理 CORS/压缩/Msgpack 编码
  sync.js          同步相关C/S共享常量定义
  syncServer.js    同步服务端；前端客户端在 src/database/syncClient.js
  routes/          各页面的路由，其中 file-service 含 fs/terminal/shell 等
  api-proxy/       OpenAI / Responses 兼容代理、限流、断点续传
  plugins/         示例后端插件
  rag/             向量数据库与本地 embedding 实现
  utils/           UserManager、PAT、压缩、MCP Server、日志钩子等
  config.default.js 配置模板
  types.d.ts       AiChatBackend.* 类型
public/
  assets/          内置的沙盒第三方库
  documents/       文档
  skills/          内置技能
  memory/          记忆模板
  *.lst            技能和记忆文件列表（构建时自动生成）
misc/              launch.sh/bat、安卓配置、Chrome 扩展、PWA 配置等
vendor/            打包的部分第三方库（如被修改的 highlight.js）
test/              测试
```

类型定义：`src/aichat.d.ts`（`AiChat.*`）、`src/openai.d.ts`（`OpenAI.*`）、`backend/types.d.ts`（`AiChatBackend.*`）是全局环境类型，新增数据结构时同步更新。

## 开发与构建命令

```bash
npm run dev
npm run build
```

### 全局常量

`APP_NAME`、`APP_VERSION`、`DB_MODE`(remote/local/mixed)、`IS_ANDROID_BUILD`、`BUILD_NUMBER`，直接当全局变量使用。
通常只用得到 `IS_ANDROID_BUILD`  
运行时数据库类型通过 `database.js` 导出的 `isIDB` 布尔变量确定  
运行时设备类型（是否支持触摸等）通过 `states.js` 导出的 aux* 变量确定

## 代码风格与约定

- 当前状态：纯 ESM，`.js` 通过 **JSDoc 注释**提供类型（`@type`、`@param`、`@returns`）。
- 新独立代码优先用兼容 type-strip 的 TypeScript。
- 前端使用 unconscious 的 JSX 与响应式原语：`$state` / `$computed` / `$derived` / `$watch` / `$store` / `$asyncState` / `unconscious(...)`。
- 文件一律 LF/UTF8；`*.bat` / `*.cmd` / `*.ps1` 使用 CRLF/GBK

## 引用

- 新增前端沙箱模块需要同时修改 `common/build-sandbox-modules.js`。
- 后端配置往 `backend/config.default.js` 加，之后覆盖 `backend/config.js`。
- 用 `src/components/Windows.jsx` 中的 `openWindow` 打开 MDI 窗口。
- 用 `src/components/Layer.js` 中的 `openMenu` `openModal` `showToast` 函数打开右键菜单、弹窗或提示条。

## 测试与验证

- 纯逻辑功能创建 `test/*.node.test.js` 并用 `npn run test` 进行 headless 测试
- 依赖UI的功能创建 `test/*.test.js` 并在 `test/tests.js` 中 import，这些测试需要 `npm run dev` 并浏览器打开 `test.html`

## 文档

见 public/skills/aint-usage/references/
- 改动环境变量、命令行参数、或后端的 API Proxy 需要修改 `public/skills/aint-usage/references/deploy-and-proxy.md`
- 改动 file-service 或数据库 API 需要修改 `public/skills/aint-usage/references/backend-api.md`