---
name: 'comfyui'
description: 'Build, modify, and execute ComfyUI workflows via JavaScript.'
---

# ComfyUI 工作流转脚本

`comfy` 模块的类型定义见 `comfy.d.ts`

类型定义缺的几个函数：
```js

/**
 * 等待任务完成并下载所有产物。
 * waitTask和downloadAll的区别是，
 * 当存在环境变量 COMFY_ASYNC 时，waitTask 会返回空数组，并在任务完成之后发送异步通知。而downloadAll忽略它
 * @param {Comfy.TaskHandle} task
 * @param {string} saveDir
 * @return {Promise<{ type: Comfy.MediaType, name: string, size: number }[]>}
 */
const waitTask, downloadAll;

/**
 * 可以通过任务ID拿到任务对象，可以用来取消任务
 * @param {string} id
 * @return {Comfy.TaskHandle | null}
 */
const getTask = id => asyncTasks.get(id);
```

## 快速参考

> 虽然 new Function 需要 `unsafe-eval` 权限，但你可以写入文件并动态 import 绕过它，顺便还能实现缓存。

> 还有，沙箱里有 `util.parseArg`，做CLI很方便

```js
import {comfy, NodeGraph, compileWorkflow, waitTask, randomSeed, progressUI} from "comfy";

// 从工作流编译；还不支持 Subgraph，但能处理 Group, Reroute, Preview 等
const GRAPH = Function('cg', compileWorkflow(JSON.parse(/* 你导出的工作流 */)));

// 数组第一项是节点/组的名称（如果你有设置）或节点的类型，第二项是它的输入属性名称。使用类型时，图中有且只能一个该类型的节点
const OPTIONS = {
   'prompt_enhance': ['Bypass to use PE', 'switch'],
   'size': ['Size (No PE)', 'value'],
   'pe_size': ['EdgeLength (PE)', 'value'],
   'seed': ['Seed', 'value'],
   'sampler': ['KSampler', 'sampler_name'],
   'steps': ['KSampler', 'steps'],
   'cfg': ['KSampler', 'cfg'],
   'scheduler': ['KSampler', 'scheduler'],
   'n': ['EmptyLatentImage', 'batch_size'],
   'prompt': ['My_LoraInPrompt', 'text'],
   'negative_prompt': ['Negative Prompt', 'text']
};

export const draw = async opt => {
   const graph = new NodeGraph(GRAPH);

   const {server = process.env.COMFY_BASE_URL || 'http://localhost:8188', saveDir = './out', ...rest} = opt;

   rest.seed ??= randomSeed();

   for (const key of Object.keys(rest)) {
      const map = OPTIONS[key];
      if (!map) throw new DOMException("未知参数 "+key);
      graph.set(map[0], map[1], key === 'prompt_enhance' ? !rest[key] : rest[key]);
   }

   // 你可以 bypass 或 mute 某个节点，或一组节点，后面这个 mute 缺省是 bypass
   // graph.disable('节点名称', true, 'mute');

   const client = comfy(server);

   // progressUI 和 true 会将生成状态反馈给用户。如果不需要可以
   //const task = await client.submit(graph);

   const task = await client.submit(graph, progressUI(), true);

   // waitTask 是沙箱内的工具函数，它自动下载文件，并且支持异步通知
   // 如果你设置了 COMFY_ASYNC 环境变量，那么 waitTask 会立刻 resolve 为空数组，并返回任务ID以供LLM取消
   return waitTask(task, saveDir);
}
```