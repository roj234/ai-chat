---
name: rp-guide
description: "Setup roleplay (RP) scenes: special code fence and HTML tags, frames, tools"
disable-model-invocation: true
---

# RP

## Markdown 语法扩展

本节东西的特点是 "non-interrupt"，本质上是一种立即执行并且不需要返回值的工具调用  
- 优点是不打断模型，可以即时生成，不增加系统提示词，还可以实现一些很好玩的场景
- 缺点是没有返回值也没有格式约束，反正我不会建议用它来更新变量。（你知道我在说谁）
- 既然我说了缺点，那么下面这些东西自然都是 fail-safe 的：模型写坏了标签不会影响大局（状态）

使用它们之前，你需要启用「MultimediaGeneration」工具集，它会初始化 `~/rpm` 挂载点
> `~/rpm` 有默认值，并且不同对话的默认值是同一个文件夹。  
> 如果要改，用 `/vfs` 命令打开管理器把它删除再重新挂载

rpm 挂载点默认只读。如果重新挂载别忘记同样设置为只读，除非你用的模型足够强。
- 只读只影响LLM的工具，不影响人工操作和缓存写入

激活工具集仅仅是启用渲染，不注入任何系统提示词。需要编写提示词让模型使用！

AI生成的文件缓存在 `~/rpm/.cache/`
- 缓存没有上限，也不会自动清理。目前你可以用 `/vfs` 打开文件管理，按修改时间排序并手动清理
- 所有AI生成文件都会被重编码以节省空间，不保留原始文件。
- 转码后的webp图片每张约50KB，opus音频每秒约4KB。
- 文件采用内容寻址，名称是prompt和相关字段（如ratio）的哈希。

大部分需要解析的文件（例如BGM自动补扩展名，HTML模板解析等）都有缓存，你可以刷新页面，或点击
设置 > 通用 > 开发者选项 > 重建系统提示词
这个操作会清除所有session级的缓存，包括其它插件的

### 图像生成

生成是声明式的，不是命令式的：模型写下“此处应有一张图”，代码负责把它变成图。模型不承担任务状态、文件路径、失败重试。
> 当然，你可以点击图片右上角的重试按钮。  
> 还有这句话是我仿GPT写的，不要烧心了。

格式：
````
```image ratio=16:9
提示词
```

```image
16:9
提示词
```
````

配置：

设置 > 工具 > 图像生成API

根据地址自动识别 `Stable-Diffusion WebUI` 兼容端点或 `ComfyUI` 兼容端点  
不支持OpenAI兼容或其它端点，因为它们再快也不可能在4秒钟内生成一张1024x的图片  
当然，你*总是*可以参考源代码自行编写兼容的插件。

如果使用 ComfyUI，你需要点击【上传 ComfyUI 工作流】按钮，上传一份可以用来生图的工作流。  
这份工作流必须使用Export按钮（不是 Export API）从ComfyUI导出

程序会尝试自动识别宽、高、种子和提示词  
请注意：这不包含负面提示词，你需要自己预设negative  
如果识别失败，会弹出提示让你创建某些节点。

### 自定义美化

> 下述模板位于 widgets 目录，按需复制到 ~/rpm/widgets 中

```widget id="letter" to="亲爱的冒险者" from="艾莉丝" date="10月24日" seal="A"
见字如面，我已安全抵达王都……
    
切记不要相信酒馆里穿红斗篷的人。
```

示例读取 `~/rpm/widgets/letter.html` 并执行变量替换，
语法：
- {{name}}          - 变量引用，必须有此键，否则抛错
- {{name|default}}  - 带默认值的变量引用，缺键时用 default（字面输出，原样保留引号等字符）

为了性能，这个文件直接被内联到主DOM中，因此无法运行脚本。
- 支持 style 标签，有 Shadow root 不会样式冲突。
- 模板会直接替换代码块外层的pre，直接出现在文档流中，没有包装元素。
- 为了实现流式渲染，"内容"不用变量替换。
    - 如果你希望渲染纯文本内容，就给目标元素(如pre)设置 `data-widget-content="raw"`
    - 如果你希望渲染markdown + HTML，则设置 `data-widget-content="md"`
    - 模板内必须有恰好一个设置了 `data-widget-content` 的元素。少于一个会报错，多则只处理第一个

#### 其它预置模板（letter也是，一共四个）

1. **`terminal.html`** — 终端日志 / 系统报告（科幻、赛博、SCP/基金会风格）
    ```widget id="terminal" title="SYS.LOG // SECTOR-09" status="ALERT"
    [02:14:09] 检测到外层气闸异常解锁
    [02:14:11] 生命体征扫描：未知信号源 (x1)
    [02:14:12] >> 建议立即封锁 4 号走廊
    ```
2. **`clue.html`** — 调查便签 / 线索残页（克苏鲁、推理、悬疑跑团）
    ```widget id="clue" title="线索 #04 · 染血的便签" tag="关键物品"
    地下室的密码不是生日，是**钟楼停摆的时间**。
    别让守墓人知道你来过这里。
    ```
3. **`scene.html`** — 场景 / 章节转场条（通用视觉小说转场）
    ```widget id="scene" time="次日 · 黎明 05:20" location="王都 · 雾港码头"
    海雾还未散去，远处的钟声敲响了第五下。
    ```

### 导演标记

`<pace>文本</pace>`
- 可以设置属性 slow medium fast instant
- 它们可以直接是键 如 `<pace slow>` 也可以是 `<pace speed="slow">` 还可以是 `<pace cps=5>`
- slow normal fast 分别是 0.5 1 2 倍标准速率，标准速率还没想好多少CPS，也许是一个设置项
- instant 的语义不同：文本会被缓冲，不显示，直到标签闭合的那一刻才出现

`<pause ms="1500" />`
- 等待 1500 毫秒

`<pause />`
- 等待直到玩家点击

### 其它标签

> - 需要同时在设置中开启HTML标签（基础）解析。
> - 这些标签会在流式生成中即时应用，你可以在设置中限制渲染速率以适合阅读。


```markdown
<bgm id="signals"/>
我今天起床去炸学校，一不小心摔了一跤<fx type="shake"/>
桌上的音响说<say voice="沉稳中年女声">你好，我是小爱同学，你的智能助手</say>，我把它扔到窗户外面了<se id="punch"/>
```

`<se id="a" vol="0.5" />`
- 播放音效，读取 ~/rpm/sfx/a.[ogg|mp3|flac|wav|...]
- 加不加引号不重要，是否自闭合也不重要，是HTML语法所以都兼容

`<bgm id="a" fade="0.25" />`
- 切换BGM，读取 ~/rpm/bgm/a....
- 0.25s 线性淡入淡出（共0.5s）

`<bgm stop />`
- 停止BGM

`<say voice="音色">需要朗读的文本</say>`
- 朗读。需要注意的是模型可能会忘记闭合标签（应该不太可能）
- 语音生成使用 OpenAI 兼容 `/audio/speech` 端点，你同时需要配置 API key
- 音色作为 voice 直接发送到 OpenAI 兼容 API
- (尚未实现) 你可以配置映射表，这样模型可以直接在里面写角色名称 `<say char="音色">需要朗读的文本</say>`
> 可以试试这个：[qwen3-audio.cpp](https://github.com/roj234/qwen3-audio.cpp)  
> 不过我 C++ 水平很菜，它只能跑 BF16 / F16  
> 但是，audio.cpp 是静态编译，一个exe几百MB，我无法接受。

`<fx type="shake" />`
- 播放全屏特效
- 目前就支持一个：shake（全屏抖动）
- 不会加很多。之后有独立的战斗模块

## 工具

GMToolkit 包含4个工具
- AskUser: 询问问题
- RollDice: 获取随机数 (5d4+3 这种)
- UpdateVariable: 结构化更新变量
- Wait: 计时等待

Wait 可以做 QTE，例如炸弹还有 60 秒就要爆炸了，你要怎么做
- Note for QTE: account reading / typing latency. The user needs time to read the prompt, think, type, and send.
- 10 seconds is only appropriate for single-key / single-click prompts. 

这些工具集可以按需打开
- 向用户提问/AskUser
- 读取当前时间/GetTime
- 始终启用 JavaScript 沙箱/RunJS
- 主动上下文管理/Compress

你也可以使用 `/compact` 命令手动进行压缩

> 注意，上下文压缩不会从磁盘上删除任何数据，只是隐藏，你可以使用对话菜单的【另存当前分支】，然后删除原始对话来真正节省空间。

## 撤销

进行分支切换或从末尾删除对话时，变量、BGM和所有非即时状态会自动回退（前提是我记得写），已有的缓存不会删除。  
如果你不从末尾删除对话（在弹窗中点击强制删除），会导致patch应用失败。对此我们没有办法（你自己点的）

## PersonaStudio 插件

这个插件是做上下文工程用的，它不包含工具也不提供语法  
它兼容SillyTavern的角色卡、预设和世界书格式，并提供存储层、UI和某些高级能力  
它和GMToolkit兼容，但没有依赖关系。

## 变量

变量基于 UpdateVariable 工具

第一次设置变量后，它以JSON5序列化形式注入【UpdateVariable之后的第一条用户消息】前，用 variables XML标签包裹
当这种消息不存在，例如模型多次调用`UpdateVariable`工具时，系统会缓存上一次的变量状态，不会让模型改一次重算一次。
- 这个缓存是内存缓存。刷新页面就会失效，而且可能导致模型的状态管理出现问题，所以我建议在一轮之内更新完。
- 以及，修改点之后的user+assistant消息必然重算一次，也就是说假设变量位于A处，后续你又更新了它，那么[A-现在]这段是必然需要重算的
- 也就是说理论上，自第一次设置变量起，你永远需要为每条消息付双倍的input
- 不过，这已经比注入在系统提示中好很多了，希望现在的ST预设不要再有人往系统提示里面塞变量。
- 以及，这种延迟注入的数学期望和立即注入是相同的，但，如果某条消息之后再也没有修改变量，那这后面的钱是实打实比立即注入省的，虽然考虑到实际情况可能省不了多少
- 延迟注入还有一个问题是会导致Lag spike，特别是在prefill慢的本地模型上
- 右键菜单可以选择立即或延迟注入

### 变量、脚本和状态栏 (未实现)

使用 `/gminit <name>` 注册 frames 脚本（临时方案，未来会改）

这会在一个沙箱中运行 `~/rpm/frames/<name>.js`，它可以导入本地文件系统的JS脚本
入口文件需要有这些导出：
```js
import {registerFrame, appendMessage, updateVariable} from 'aint:frames';

let statusBar;

// 初始化回调
export async function init(variables) {
	statusBar = await registerFrame('statusBar', {
		width: 400,
        height: 300,
        // ...
    });
	
	// ...
};

// 变量更新回调
export async function update(variables, diff) {
	
}

export async function compose(messages) {
	
}

// 回合开始回调，应当禁止调用 send
export async function turnStart() {

}

// 回合结束回调
export async function turnEnd() {
	
}

```
- `appendMessage(string | OpenAI.ContentPart[]: message, boolean: send = true)` 插入一条用户消息，并发送（参数2）

variables 顶层，以 _ 开头的字段，模型看不到，也无法操作它们，这些是只属于 JS 的字段。
变量必须JSON可序列化，序列化大小不得超过1MB。
每轮之间，会存变量的差异以便将来撤销，一次差异记录不得超过64KB

### 变量更新、选项、状态 (未实现)

一般的，你可以用 GMToolkit 提供的变量更新工具，也可以用实验性 JSON Schema 的变量更新方案。
- 基于AskUser/UpdateVariable/Compress工具：模型可能忘记调用，也可能调用失败，但是失败了模型能修，然后Harness会merge所有的过程只留下结果。
- 实验性：用JSON Schema在一次调用中生成总结，变量状态，和选项，缺点是模型只有一次机会。
