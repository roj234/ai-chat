---
name: wait-guide
description: "Use parallel Wait to avoid polling when waiting for background processes, asynchronous events or Windows window."
---

# 等待事件

`Shell` / `Spawn` 运行超过 30 秒会自动转后台，退出时发送通知。命令启动后，还有独立工作就先做；下一步依赖结果时再用 `Wait`。若启动后就要等，可并行调用：

```text
Spawn {program: "npm", arguments: ["run", "build"], background: true}
Wait {duration: 300, label: "等构建"}
```

`duration` 是本次等待的上限（秒）。收到消息会提前返回，核对事件来源、进程 PID 和退出码。超时只表示这次等待结束，不代表任务失败。根据任务期限决定继续等待还是向用户报告进度。

服务就绪不是进程退出，不触发事件。等服务就绪时，使用就绪后退出的检查脚本，一次调用等到结果，避免模型反复检查。

## Windows 窗口

```js
RunJS({scriptPath: "~/skills/aint-wait/watch-window.js", argv: ["--title", "记事本"], timeout: 60})
```

- 用 `--list` 枚举当前窗口；等待时至少指定一个筛选条件：`--title`、`--process`（均按子串匹配）或 `--hwnd`。
- `--state` 可选 `appeared`（默认）、`missing`、`foreground`。
