
# 生图 / 视频 / 歌

多媒体生成有两种
- 一种是基于工具的，**模型**调用脚本生成，有任务、文件、取消的概念。  
- 另一种是给RP用的，**你**配置模型和参数，模型按要求生成markdown代码块，里面只放prompt，渲染器自动生成图片。

## 工具调用

> 首先，无论如何，你都可以让模型自己写代码。不是吗？

### ComfyUI

本项目的 ComfyUI 驱动模块在 `/common/comfyui.js`，有[类型定义](../files/aint-comfy/comfy.d.ts)，在沙箱内可以模块 `comfy` 导入。

详见[指南](../files/aint-comfy/SKILL.md)


### SD.cpp / WebUI / 其它

直接让模型写脚本，反正都是解析参数再 fetch 几十行

沙箱里面现在有 `util.parseArg` 用

## RP

相关实现位于 `plugins/tools/multimedia_generation.js` 
它注册了两个自定义 code fence 渲染器，处理这两种代码块：

````

```image
[可选:长宽比]
提示词
```

```voice
音色
需要朗读的文本
```

````

生成是声明式的，不是命令式的：模型写下“此处应有一张图”，代码负责把它变成图。模型不承担任务状态、文件路径、失败重试。
> 当然，你可以点击图片右上角的重试按钮。  

脚本还注册了「MultimediaGeneration」工具集，它不包含系统提示词，也不向模型暴露任何工具，
它的目的是让你（用户）初始化工作区挂载，以缓存生成的图片

语音生成使用 OpenAI 兼容 `/audio/speech` 端点

未来我还会加内联 BGM 内联场景之类的节点……
毕竟，我已经发现RP和RPG不是同一个东西了。
当然，Agent永远是我框架的核心

> 可以试试这个：[qwen3-audio.cpp](https://github.com/roj234/qwen3-audio.cpp)  
> 不过我 C++ 水平很菜，它只能跑 BF16 / F16  
> 但是，audio.cpp 是静态编译，一个exe几百MB，我无法接受。
