# 工作台主助手能力覆盖表

截至 2026-12-24，首页主助手与配置、流程两个专业子 Agent 在本地单用户模式可用。表中「原页面」是该能力的产品入口。完整阶段和验收命令见[工作台主助手实现路线](workbench-assistant-roadmap.md)。

| 板块 | 主助手入口 | 权限和副作用 | 验证 |
| --- | --- | --- | --- |
| 主会话、历史与恢复 | 首页对话、历史侧栏和停止按钮 | 主会话按回合及修订记录。有序事件与查询恢复共用同一记录。重启将未完成操作标为待核对 | 断流、刷新、重放、取消、重启 |
| Agent 多轮设计 | Mastra `agent-builder`、`get_agent_design`、`select_task`、`abandon_agent_design` | 原生委派经 `design_agent` 产品回调续接本会话的独立设计任务。方案可在抽屉查看和编辑 | 多轮澄清、切换恢复、取消、手工冲突 |
| Agent 查询与保存 | `list_agents`、`get_agent`、`save_agent_design`、`create_agent`、`update_agent` | 用户要求时创建或按最新修订更新草稿。可直接修改的字段限于名称、描述、提示词和模型 | 真实创建与定向修改，重复请求幂等 |
| Agent 试跑 | `test_agent`、`get_run` | 固定本次草稿配置并消耗模型额度。可将同会话已发送附件全文分别映射到指定输入字段。运行结果按会话归属查询 | 真实翻译、行动项提取与技能生效 |
| Agent 固定版本 | `publish_agent_version`、`list_agent_versions`、`get_agent_version`、`bind_workflow_role` | 用户确认后可发布最新草稿。固定流程角色需通过对应配置的独立试跑。删除卡片、工具权限和输出契约在 Agent 页管理 | 旧修订、试跑失败和跨任务绑定拒绝 |
| Workflow 设计与草稿 | Mastra `agent-workflow-designer`、`get_workflow_design`、`save_workflow_design`、`abandon_workflow_design` | 原生委派经 `design_workflow` 产品回调续接任务。优先复用固定版本，缺少角色时转入配置子任务。按最新设计修订生成草稿，保留冲突的画布 | 真实串行、条件、并行、缺角色补齐、刷新续接及右栏细调 |
| Workflow 执行 | `list_workflows`、`get_workflow`、`run_workflow`、`rerun_workflow`、`get_run`、`cancel_run` | 按最新修订运行草稿。可将已发送附件全文映射到输入字段，或从同会话的同一流程草稿运行复用完整输入。对话可按运行和节点 ID 查询顶层节点实际输入、输出、尝试次数、固定版本和错误。可在主对话右栏打开运行详情、提交审批决定，并按终态草稿试跑的原输入复跑。发布、删除和直接画布编辑走 Workflow 页 | 实际运行、条件双分支、并行节点输出、取消、审批重启恢复及原输入复跑 |
| Workflow 附件导入与缺失版本修复 | 输入框 JSON 附件、`get_workflow_attachment`、`import_workflow_attachment`、`bind_workflow_draft_agent` | 确认后生成独立草稿。可将经过独立试跑的固定版本绑定到原草稿的指定 Agent 节点，沿用现有输出契约和最新修订 | 对话导入、刷新、过期、版本缺失、修订和重放 |
| Skill 附件与导入 | 输入框附件、`get_skill_attachment`、`import_skill_attachment` | 本会话暂存 JSON，工具读取校验摘要。确认后导入本机 Skill Hub。暂存期限为 24 小时 | 校验、跨会话、过期、大小、内容哈希和浏览器恢复 |
| Skill 生命周期 | `list_skills`、`get_skill`、`install_skill`、`bind_agent_skill`、`uninstall_skill` | 精确版本，按 Agent 修订绑定或解除。卸载保留本地包。下载、更新、回滚和远端发布走 Skills 页 | 两类技能真实导入、安装、试跑生效、解除与卸载 |
| 模型配置与连接检测 | `list_models`、`test_model_connection`、设置快捷入口 | 模型与密钥通过专用表单维护。显式测试使用当前连接引用和一次无工具文本请求，消耗少量额度 | 真实连接、旧引用、取消、并发、失败脱敏 |
| 本人资料 | `get_my_profile`、`update_my_display_name`、个人资料页 | 本地昵称与简介共用存储。聊天写入范围为昵称，按原值校验同字段冲突 | 真实主对话与页面双向同步、字段合并、冲突、重放 |
| 界面主题 | `get_my_theme`、`update_my_theme`、设置页、侧栏 | 本地深浅主题共用服务端设置。只按显式要求修改，旧值冲突时重新读取 | 真实对话、页面即时生效与刷新、旧偏好迁移 |
| 减少动效 | `get_my_motion_preference`、`update_my_motion_preference`、设置页 | 本地工作台共享设置。关闭时跟随设备，聊天写入校验原值 | 真实对话、浏览器实际过渡、刷新、冲突与重放 |
| 界面语言 | `get_my_interface_language`、`update_my_interface_language`、设置页 | 简体中文和 English，覆盖导航、会话菜单、设置页、模型配置和主对话常用控件。Agent、Workflow 和 Skills 专业页面待补译 | 真实中英文对话、页面即时生效与刷新、旧值、冲突和重放 |
| 普通聊天和 CLI | 业务聊天、设置页、`orbit` | 分别通过现有产品入口执行。主助手回合与业务聊天会话各自保存 | 原入口回归 |

工具定义见 [WORKBENCH_TOOLS](../packages/runtime-contracts/src/workbench-tools.ts)。页面与 API 共享原有领域服务，后续可按板块定位到 [Web 主对话](../apps/web-console/src/features/workbench)、[BFF 主会话和操作](../apps/bff/src/workbench)、[Mastra 主助手运行时](../apps/agent-cli/src/mastra/workbench)。

## 页面与对话入口

| 页面 | 对话直接操作 | 子 Agent 协助 | 页面操作 |
| --- | --- | --- | --- |
| Agent | 查询、创建与定向修改、独立试跑、查运行、发布固定版本 | 多轮配置、补齐 Workflow 角色 | 编辑完整配置、工具权限、输出契约、删除、打开业务会话 |
| Workflow | 预览和导入附件、微调草稿、替换已试跑的固定版本、启动草稿试跑、查询和取消 | 设计、从支持的现有草稿派生方案、生成可编辑草稿 | 画布结构和映射、审批、发布、发布回归、版本差异与恢复、模板、导出、删除 |
| Skills | 查询、上传和导入本地 JSON、安装、卸载、绑定与解除精确版本 | 在 Agent 配置任务中选择已安装技能 | 仓库下载、更新、回退和远端发布 |
| 模型 | 查询已配置模型、按请求测试连接 | — | 新建、修改或删除模型连接，通过专用表单填写密钥 |
| 个人设置 | 查询资料、改昵称、切换主题、动效和界面语言 | — | 编辑简介、快捷键及其他个人偏好 |
