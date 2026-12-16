# Aint 审查记录（2026-12）

## 5. 分支导出，已复现，未修改

使用 src/data-exchange.js 的 cleanMessages 和 src/utils/BranchManager.js 的 enableBranchesForTest 模拟导出并重新分配消息 ID。原始消息为 root、question、A、B，其中 A 与 B 同父，B.parent = 2，当前选中 A。只过滤哨兵时，重建后仍选中 A。

按 plugins/persona_studio/persona-studio.js 的方式在路径索引 1 插入 id 为 -1 的问候语后，bm_leaf 从 3 变成 4。导出过滤问候语却保留 4，重建后选中了 B。此例 parent 仍为 2。建议按导出后保留的消息重算叶子位置，计入重建的哨兵。跨临时消息的 parent、折叠和完整空库导入尚未验证。

## 其他尚未解决的情况（静态检查）

- src/components/UserInputComposer.jsx 已向原会话追加消息，但解析后仍无条件清空当前输入和附件。用 A 解析期间切到 B 输入草稿验证。
- src/database.js 已回滚新会话 ID 并延后替换快照，但 catch(databaseError) 仍不向调用者报告失败，批量导入可能误计成功。

## 暂不修复（路径相对 backend/）

- `routes/vectordb.js`：自定义维度未持久化，缓存驱逐或重启会按默认维度解释文件；list 未打开库的数量为 0，并非真实计数。实际使用前需存维度、检查记录对齐，区分未知与空库。
- BUG-08：`routes/search.js` 仍靠 size===0 触发历史回填。提前产生一条新向量、回填失败或中断，都可能留下不完整索引；历史回填按非空正文，实时更新按 user/assistant，角色范围不一致。启用前明确范围、模型版本和重建入口。不要直接把旧文件作为可信索引。
- CLEAN-05/06：向量键编解码重复、fileLock 首次等待不能及时感知断开；不影响当前限资源的设计意图，暂不抽象统一锁。
