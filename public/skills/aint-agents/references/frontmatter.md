## Frontmatter 参考

```yaml
---
# 全局唯一名称 建议 kebab-case
name: code-reviewer
# 一句话描述何时使用
description: Reviews code for quality and best practices. Use proactively after writing or modifying code.

# 空格分隔的工具白名单；省略则继承调用方
tools: Read Grep Glob
# 引用的预设ID（是模型ID的超集） 默认继承
# 如果指定的预设无法找到，创建将失败
model: inherit
# 最大连续工具调用次数（收到其它代理的消息或通知时重置） 默认200
maxToolTurns: 300
# 最大总消息数 默认无限制
maxTurns: 500

# 文件系统配置（见 mounts.md） 默认继承
mounts:
  '/': { fs_type: api, fs_server: "沙箱1" }
  'skills': { fs_type: db, fs_base: skills }
  # 使用这个（扩展运算符），继承调用方文件系统，而不是覆盖
  '...': true

# 控制子智能体的根文件系统权限
acl: path/to/acl/file

# 使用 gitignore 语法在根文件系统的 Glob 中排除项目
ignore: path/to/gitignore

# 技能名称或可访问的本地文件，读取并注入系统提示（从mounts定义的文件系统读取！）
skills:
  - some-skill
  - ./balabala.txt

# 自动激活的工具模块，仅支持字符串（见下文）
mcpServers:
  - Exa

# 重定向配置，见 redirect.md
redirect: { target: file, path: asd.txt, id: 0 }

# 子智能体类别（见下文）
kind: basic
---

正文：子智能体系统提示词
```

### mcpServers

实质上是工具模块的名称：可以填内置模块、手动添加的MCP模块或插件注册的模块。

- **目前仅支持字符串模块名**。内联对象定义（name/url/key）尚未实现。

### 类别（kind）

`basic` 之外的类别由插件注册，类别无效会导致创建失败。
可能存在的类别：

- `character`（PersonaStudio 插件）：同时必填 `character: <角色卡名称>`，指向一张已存在的角色卡。

## 占位符（args 模板）

frontmatter 的任意字符串值中可以使用 `{{ }}` 占位符，取值来自调用时传入的 `args` 数组：

```yaml
# 无默认值：缺少对应 argv 时创建失败
maxTurns: {{ argv0 }}

# 使用默认值
kind: {{ argv1 | "basic" }}

# 字符串中的插值
acl: path/to/{{ argv2 | "test.acl" }}
```

类型规则：

- 当**整个值就是一个占位符**（如上例的 `maxTurns`、`kind`），替换结果按 JSON5 解析，可得到数字、布尔、对象等类型。
  例：`argv = ["3"]` 时，`maxTurns` 的值是整数 `3`。
- 默认值原样保留引号，`{{ argv1 | "basic" }}` 缺省时替换为 `"basic"`——恰好是合法的 JSON5 字符串，因此类型依然正确。
- 占位符嵌在更长的字符串中时，结果永远是字符串。

因此可以为任何字段使用占位符，在调用时按需传入——包括 redirect 字段。
