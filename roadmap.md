# 路线图 / 已知问题

## TODO

- 修复被LLM搞坏的WaveNav，然后重写MediaPlayer和director
- 后端支持ACL
- 某些模型支持在输出 content 之后，调用工具之前进行思考，对这种模型 OpenAI 兼容 API 有些捉襟见肘了
- ACL现在会约束所有操作，包括那些通过Explorer的，不应该。
- 加入跨Worker边界的JSX解析器和响应式！
  - 实现RPG框架！

- 定时任务！
- 支持撤销的情况下底部加一个review菜单 已修改XXX行 【撤销】【review】【接收】
- 加入Goal模式
- 子智能体回调脚本允许运行在同一个线程内
- 实装sadbox
- Browser Use
- RunJS 支持异步
- /fsync提交文件的diff而不是修改时间
