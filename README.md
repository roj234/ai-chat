# Aint - Agent for power users (?)

现代化的高性能纯 Web 多用途 AI 前端，基于 [Unconscious](https://github.com/Roj234/unconscious) 响应式框架。

![Social](public/social-preview.webp)
 
> 5.x 版本是 RP 相关的大型更新，后续还会有多个版本继续补充更多 RP 内容。  
> [查看新增内容](public/skills/aint-rpm/SKILL.md)    
> 相当一部分代码由最可爱的 Gemini 4 Neon 和 GPT 6.3 Astra 编写。  
> 如何区分？有很多测试的多半是 AI 写的（当然还是经过我 review 的）
> 
> ⚠️ 破坏性变更：再次修改了部分工具名称，继续不兼容之前版本的工具对话了喵！  
> 另外，已删除独立的更新日志文件，以后（之前也是，从来如此）所有值得记录的内容都会直接写在 commit message 里。

## 为什么选它

大部分 LLM 前端都是臃肿的 SaaS 复制品，剩下那些基本又是脆弱的周末项目。  
不仅如此，它们还
- “专注一个功能”：只能聊天、只能做项目，或者只能角色扮演。  
- 硬盘杀手：喜欢两万个 py/js 还有比中子星更重的 node_modules 吗
- 内存杀手：bun 对 Windows 的支持还是实验性，issues 里挂着好几个没修的内存泄漏，甚至没法在 cmd.exe 里运行 —— 直接卡死

这是我，一个重度依赖洁癖，内存洁癖，代码体积洁癖，写给自己的项目。

- **功能没有边界**：你可以在RP会话中调用MCP，在Coding Task中进行对话分支，以及各种工具
  - 产品用途不应决定能力上限，它们生来可以组合，应该组合，将会组合。
  - 尽管有的组合可能不尽如人意，*但它可以。*
- **前端 2MB**，后端 500 KB，无依赖
- **只需要浏览器**：Chrome (or WebView) 118+，提供有限的 Firefox 支持。
- **不需要 Docker，不需要编译，不需要 node_modules，Postgre或者Redis**
  - 不用后端，你的敌人只有 CORS（安卓版请求走 native 无此问题）

## 为什么不选它

- 功能很多，文档很少，上手可能困难。
- 测试较少，可能存在 bug
- 单人项目，可能随时破坏性更改
- 开发缓慢，我一天能写两千行已经很牛逼了，AI一天能写二十万行。
- 纯前端，无法在无头环境运行，但支持手机远程控制（需后端）
- 前端仅支持 OpenAI Chat Completions 兼容端点
  - 你需要使用后端并进行配置才能使用 Responses / Gemini / Anthropic API
  - 作为代价（？）后端的协议转换能完美保留加密思维链，比大部分中转程序更好（使用 OpenRouter 思考格式）。

## 特性

### 高性能，低内存

> <details>
> <summary>性能是一种尊重。</summary>
> 不信请找其他 Web 甚至 CLI 实现 profile 一下。<br/>
> 建议选 Svelte 做的，我担心 React 输的太惨
> </details>

- **流式渲染**：Markdown、公式，语法高亮和 HTML 标签全部流式渲染
  - 自研乐观预测增量解析器，性能比大部分传统解析器（如 `marked`）好两个数量级，20MB/s
  - 语法高亮使用比 `shiki-stream` 更快的启发式(非精确)算法，在 4k160 下流畅更新
  - 乐观预测**提前加粗，消除布局抖动
  - 甚至允许撤回尾部字符，prefill 时用
- **虚拟列表**：对话和代码块均使用**支持选区复制**的虚拟列表
- **按需加载**：沙箱模块，KaTeX、Mermaid、语法高亮等按需加载

### Agent & 工具

- **完全可编辑**：事后甚至事前修改任何消息、工具调用参数、结果、思维链
- **本地 Agent**：完整的虚拟文件系统，不需要后端就能操作文件，执行 JS 脚本，创建子智能体！
  - 完善且安全的本地 ESM 沙箱，联动文件系统，直接导入文件，还有 `node:fs/promises` 和 `node:path` 可用！
  - 在 OPFS 文件系统中交互式上传和下载文件（夹），并可实时预览多种文件，包括HTML项目（额，*暂时*要自己刷新）
  - 从来没有人！没有人！！如此发挥浏览器的潜力！！！
- **可选后端**：命令执行、文件去重、工作区隔离（`--workspace`）
- **MCP 支持**：接入任何 MCP 服务器
- **记忆系统**：一个符合作者哲学的记忆插件，不满意？反正有 MCP
- **PTC**：支持程序化工具调用
- **ACL/ignore**：通过DSL支持细粒度的文件系统权限控制，read write list
- **自动配置bash**：在 windows 上，且没有 bash 时，自动下载并安装 busybox-w32-unicode
- **RunJS沙箱**：在浏览器中支持音频转码、办公文件解析，数学计算，3D渲染……并且可以直接导入大部分npm包
- **ComfyUI CLI**：将ComfyUI工作流转化为基于JavaScript的CLI/脚本
- 一些烂大街我认为完全没必要提的东西
   - 比如支持基于hunk的文件编辑，一次替换多个部分
   - 工具输出会进行消毒防止special token注入
   - 命令执行返回有长度限制避免撑爆上下文……
   - VFS 可以让 Agent 同时操作多台电脑，比如一边在Windows上面测试一边在Linux上面测试

### 角色扮演

- 支持导入酒馆（SillyTavern）角色卡、世界书、预设（JSON / PNG）
   - 导入，而不是兼容，意味着会转换为自有格式，无法原样导出。
- 基于工具调用/文件系统的世界书：精度和省钱吊打正则匹配
- 内置一些动画控件，这也是目前100%AI维护的代码，我只声明API，它是完全独立的原生ESM，甚至可以复制到你的项目里去用
- RPG 框架（WIP）：100%流式，不依赖正则，基于模型先验
   - 支持图片、声音、TTS、状态栏、Widget、脚本、变量、总结，以及插件化，你或AI可以自行添加新的同类语法。
   - 通过工具调用或 JSON Schema 进行变量更新和总结，保证模型不忘记也不失败
   - 与某常用实现不同，它基于文件系统，以压缩包导入导出，对模型开放，并提供编辑用的Skill。
     - 一个足够强的模型可以一边讲故事，一边构建组件，你也可以分享你的故事
   - 这个方案既不依赖复杂的正则表达式，也不强迫模型完美复述几十KB的模板代码，当然也不*直接*要求模型以XML或JSON标签回复。
   ![ReactiveJSON example](./media/reactive_json.gif)

### 用户体验

- **自适应回溯解码（AntiSlop 采样器）**：对模型已经做出的选择进行追溯性纠正；拒绝"AI 八股"！
- **ZIP 导出**：多媒体不使用 Base64，体积小，便于查看、编辑
- **请求日志**：每条消息可追溯计费信息，并提供按日期聚合的统计图表
- **TTS & 文生图**：内置工具，BYOEndpoint，TTS为实验性功能，文生图已稳定可用（需手动开启插件）
- **暗色主题 & 移动端适配**：手机能用，手机好用，还有安卓版
- **内置静态服务器**：无需安装（？）、无需命令行，浏览器内直接托管工作区文件！
  > chrome几百MB给了你多少功能，却很少有人真正的把它用到极致
- **多端同步（需后端）**：数据无缝同步，多端同步流式渲染！
- **断线重连（需后端）**：无线连接断开了？后端替你缓存，像大厂 App 一样后台生成！
- **远程控制（需后端）**：手机或PC控制另一台PC；需要在设置中允许远程
- **API代理（需后端）**：把你的Key共享给别人，限制RPM或TPM，简单（可能并不）的小锅饭

## 快速开始

![preview](media/preview.webp)

[在线体验](https://roj234.github.io/ai-chat/) 静态版本，或从 [Release](https://github.com/Roj234/ai-chat/releases) 页面下载构建产物：

| 文件                 | 说明 |
|--------------------|------|
| `full_release.zip` | PC 完整版，含前端和后端，解压后运行 `launch.sh` / `launch.bat` |
| `dist.zip`         | 前端文件压缩包，需要自行部署 |
| `AiChat_<版本>.apk`  | 安卓版，最低系统版本 Android 12 |

PC 版默认端口为 3000，可通过 `-p <端口> --data <数据目录>` 参数修改。  
默认不允许命令执行，安全责任属于你，请在容器中运行[专用文件访问服务](public/documents/build.md#命令行参数)
- 尽管如此，回落的JS沙箱也有相当多的API可用

### 静态部署 

把解压后的 `dist/` 扔进任何静态文件服务器：

```bash
# nginx
cp -r dist/* /var/www/html/

# llama-server
llama-server --path ./dist
```

### 使用后端

```bash
./launch.sh
```
或在 windows 上双击 bat  
使用前需要编辑后端配置文件 config.js

## 文档

| [使用指南](./public/skills/aint-usage/SKILL.md)
| [开发环境搭建和LLM代理](./public/skills/aint-usage/references/deploy-and-proxy.md)
| [设计哲学和为什么用 LGPL](./public/skills/aint-usage/references/about.md) 
| [插件和角色扮演相关功能](./public/skills/aint-usage/references/plugin-and-rpg.md) 
| [已知问题和计划中的功能](./roadmap.md)

## 依赖 (带链接的均已 vendored 在项目中)

- Driver.js 新手引导 (30KB) *计划删除*
- [lamejs](https://github.com/zhuker/lamejs) 录音输入 (148KB)
- [highlight.js](https://highlightjs.org/) 语法高亮 (360KB) *有修改*
- [pele](https://pele.run/) 1.13.0 图表 (725KB) *有修改*
- [Modern Normalize](https://github.com/sindresorhus/modern-normalize) *有修改*
- 本项目的 markdown, latex 和 JSON5 流式解析器均位于 @roj234/ 中

### 后端
无，你可能会好奇 iconv-lite 也没有吗？详见：`@roj234/uconv`  
更加离谱的是我为了从来没用过的语义搜索和向量数据库承担了 100 KB 的体积（markdown 预处理打包了 mdstream 和 deltatex）

浏览器需求：Chrome 118+  
在 118-124 上测试  
最低需求最近大概不会改变，新版 Chrome 的 MD3 巨丑

## 鸣谢

- [DsChat](https://github.com/huzpsb/DsChat)：可编辑工具调用和 Human-as-tool 的灵感来源
- [Busybox for Windows](https://frippery.org/busybox/): 在 Windows 上用它实现 bash，当然 cygwin(git) 的也可以
- Chrome和V8

## See also

- 我的 [llama.cpp 分支](https://github.com/Roj234/llama.cpp)：兼容 OpenAI 规范的思考开关/预算、JSON Schema 预填充
