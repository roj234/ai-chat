## 重定向（redirect）

每轮结束后触发，将生成的 content 字段送往指定目标。  
**设置 redirect 会强制后台运行**：创建调用立即返回，不等待子智能体完成。

```yaml
# 追加写入文件，完成后向 id 指定的代理发送 ping 通知
redirect: { target: file, path: asd.txt, id: 0 }
# 交给 JS 脚本处理（见下）
redirect: { target: script, path: check.mjs, id: 0 }
# 直接把结果作为消息转发给另一个代理
redirect: { target: agent, id: 12 }
```

- `id`：file / script 目标在完成（或出错）后接收 `<agent-message type="ping">` 通知的代理 ID。
  回复本体进入文件/脚本，ping 只是通知（脚本目标的通知内容是控制台输出或异常，若没有则不发送通知）。
  特殊值 `0` = 创建者（仅 frontmatter 中可用）；其它取值必须是当前会话拥有的代理，否则创建失败。
- file 目标为**追加写入**；子智能体出错时写入内容带 `Agent error:` 前缀，脚本异常时通知内容带 `Script error:` 前缀。

### script 目标

`path` 必须指向**代理启动者**文件系统中的 ESM 模块。脚本在独立的 RunJS 沙箱中运行：

- 60 秒运行超时；无额外权限；继承主代理的文件系统。
- 同一子智能体的多次触发在同一个线程上执行，10 分钟空闲超时，只靠变量保存状态是不可靠的。
- 用文件系统保存状态时，建议用 AGENT_ID 分区，否则会有并发问题。
- 若 `AGENT_ERROR` 为 true，脚本必须主动通知（哪怕直接抛出），否则会把错误吞掉。
- `process.env` 环境变量：

  | 变量 | 类型 | 含义 |
  |---|---|---|
  | `AGENT_ID` | number | 子智能体 ID |
  | `AGENT_OWNER` | number | 创建者 ID |
  | `AGENT_ERROR` | boolean | 本轮是否错误 |
  | `AGENT_RESPONSE` | string | 子智能体的回复内容，或者错误详情 |

- `"agents"` 宿主模块：

  ```js
  import { notifyAgent, retry } from "agents";

  // 直接发送原始消息，不会附加 XML 标签；id = 0 表示创建者
  await notifyAgent(1, "example"); // (id, content)

  // 把消息发回子智能体自身并再运行一轮，实现 ReAct 循环等高级特性
  // 注意：retry 总是抛出异常，不要捕获它！
  if (retryCount < 10)
    await retry("格式不符合要求，再试一次");
  ```
