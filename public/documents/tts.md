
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

相关实现位于 `plugins/gm_kit/GMToolkit.js`  
详见[指南](../files/aint-rpm/SKILL.md)