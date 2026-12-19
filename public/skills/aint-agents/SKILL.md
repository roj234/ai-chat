---
name: agents-guide
description: Write sub-agent definitions and design multi-agent workflows.
---

# 子智能体

一次性任务用 CreateAgent 的 `task`。要复用提示词或固定工具权限，写成 Markdown 文件。

## 最小定义

保存为 `./agents/doc-checker.md`：

```markdown
---
name: doc-checker
description: 核对文档中的配置示例与实现是否一致。
tools: Read Glob Grep
---
只检查任务指定的文档和实现。逐项列出不一致之处，附双方的文件路径和行号。区分已确认的问题与无法核实的内容。
```

- 按名称调用：系统扫描根文件系统的 `./agents` 和启用 Skills 后的 `~/skills/agents`，注册带 `name` 的 `*.md` 定义。裸名称不得包含 `/` 避免与文件混淆。用 `definition: "doc-checker"`，具体检查范围写进 `task`。
- 按文件调用：专用定义放在扫描目录外，`definition` 填显式路径。这样名称和描述不会常驻主代理上下文。
- 省略 `tools` 会继承调用方的工具。只读任务显式列出所需工具。
- 省略 definition 时，若名称为 `general` 的定义存在，将自动执行它，而不是内置的默认定义

## 分工与验收

仅在并行处理、隔离大量材料或独立复核有明确收益时委派。每个任务写清输入范围、可改文件、交付格式和验收条件。避免并行写同一文件。主代理核对结果、处理冲突；结构化交付可用 `ValidateJson` 校验。

## 按需查阅

- [配置字段与 args 模板](references/frontmatter.md)：模型、轮次、技能、工具模块和参数替换。
- [挂载与权限](references/mounts.md)：覆盖 mounts 前先查继承规则；访问控制另见 [ACL](references/ACL.md)。
- [结果转发](references/redirect.md)：将输出交给文件、脚本或其他代理，处理通知、错误与重试。
