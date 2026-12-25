# Orbit 主 Agent 模块化路线图

更新于 2026-12-23。主 Agent 装配、Workflow 原生委派、附件导入及跨模块综合验收已通过。账号与设置已接入主对话读资料、改昵称、切换深浅主题、减少动效和切换界面语言。专业页面的双语覆盖待补。[现有能力及入口](workbench-capability-coverage.md) · [既有实现与验收记录](workbench-assistant-roadmap.md)

## 目标架构

首页主 Agent 可以配置 Agent、挑选业务 Agent 搭建 Workflow、回答本人账号问题，并调用各 Tab 已注册的产品操作。Agent、Workflow、Skill、账号与设置作为可独立接入的模块，在现有 BFF 和 Agent Runtime 内装配。

| 层 | 职责 |
| --- | --- |
| 主 Agent | 理解需求、追问、选择工具或委派专业子 Agent，汇总实际结果 |
| Mastra 专业子 Agent | 通过 `agents` 注册。配置子 Agent 设计 Agent，流程设计子 Agent 规划角色、节点与数据绑定。各自拥有职责、上下文和工具集合 |
| BFF | 管理用户身份、授权、主任务与设计会话、资源修订和操作记录，调用各领域服务 |
| 业务 Agent 与 Workflow | Workflow 节点绑定固定的 `AgentVersion`，由 Mastra Workflow 按图运行。用户可在 Agent 页试跑和管理版本 |
| Web | 首页展示进度、方案、错误和资源入口。各 Tab 使用相同的领域服务，提供查看和细调入口 |

例如用户说「把这份 Workflow 导入，加一个术语翻译步骤」。主 Agent 先调用导入预览，再委派流程设计子 Agent。已有合适的翻译 Agent 固定版本时直接复用。缺角色时委派配置子 Agent，保存卡片并独立试跑，通过后固定版本并绑定。用户在首页继续调整，也可以打开画布查看草稿。

## 统一接入协议

| 契约 | 模块提供什么 | 平台负责什么 |
| --- | --- | --- |
| 工具注册 | 稳定工具 ID、用途说明、输入 Schema、读写类型、操作权限及处理器 | 共享契约定义工具。BFF 在装配时注册处理器，Runtime 使用当前可用的工具描述 |
| 子 Agent 注册 | 稳定 ID、委派说明、允许工具与结构化结果约定 | Runtime 组装 Mastra `agents`。BFF 保存 `taskId` 与 `designSessionId` 的对应关系 |
| 调用上下文 | 按需读取当前用户、会话、任务、资源修订与取消信号 | 服务端从可信会话取得身份并校验资源归属。父回合预算约束主助手、子 Agent 与摘要 |
| 工具结果 | 结构化数据、错误码、资源引用或运行 ID | BFF 使用现有 `WorkbenchOperation` 记录状态和结果。Web 根据资源类型打开对应 Tab |
| 委派结果 | 方案引用和修订、待确认问题、缺失角色或明确失败 | 主 Agent 根据真实状态决定继续追问或执行下一步。设计、保存、试跑、发布分别记录 |

首版采用代码装配。共享契约放在 `packages/runtime-contracts`，BFF 处理器归各领域，Mastra 配置与钩子留在 `apps/agent-cli`。模块接入时显式声明依赖。流程缺少角色时，由主 Agent 通过任务引用协调，流程模块只消费 Agent 的配置、验证和固定版本结果。

## 交付顺序

| 阶段 | 可交付结果 | 依赖 |
| --- | --- | --- |
| 1. 模块注册（已完成） | 已有 Agent、Workflow、Skill 和模型工具通过注册执行 | 当前主助手闭环 |
| 2. 原生配置子 Agent（已完成） | 首页可通过 Mastra 原生委派完成多轮配置、保存和试跑 | 阶段 1 |
| 3. 原生 Workflow 设计子 Agent（已通过本地验收） | 首页可通过原生委派复用或补齐角色，保存并执行 Workflow | 阶段 2 |
| 4. 账号与个人设置（资料、主题、动效和首批双语界面已验收） | 首页可查当前账号资料、读偏好、更新允许的字段 | 阶段 1，可与阶段 2、3 并行 |
| 5. Workflow 附件与导入（已通过本地验收） | 首页可上传、预览、导入草稿，并打开画布或继续设计 | 导入依赖阶段 1，续接原生设计依赖阶段 3 |
| 6. 扩展与综合验收（已通过本地验收） | 模块可装配和停用，验证跨模块任务及各 Tab 操作覆盖 | 阶段 1–5 |

### 1. 建立模块注册

- [x] 从现有工具目录提取各模块定义，保留现有工具 ID、参数和回执格式。按注册表匹配处理器，启动时检查重复 ID、缺少处理器和缺失依赖。
- [x] 将会话授权、回合预算、操作幂等、结果待核对和记录保留在公共执行入口。模块处理器负责领域校验并调用现有服务。
- [x] 将工具的可用范围用于 Runtime 组装及 BFF 调用校验。已有操作历史按原工具 ID 可读。

**验收。** 已有 Agent 查询、保存与试跑，Workflow 查询与运行，Skill 导入与绑定均从注册入口执行。重复操作只写一次，未知或未启用能力被拒绝，流程操作结果仍可从首页跳转。

装配时通过 `WorkbenchModule` 绑定各领域工具，BFF 随回合发送已注册的 `toolIds`。Runtime 只加载名单中的共享工具定义，BFF 回调使用同一份注册表。BFF 和 Runtime 上线时需一并更新，以匹配内部回合契约。

[共享工具契约](../packages/runtime-contracts/src/workbench-tools.ts) · [注册表](../apps/bff/src/workbench/workbench-tool-registry.ts) · [公共操作入口](../apps/bff/src/workbench/workbench-operations.service.ts) · [现有操作回归](../apps/bff/test/unit/workbench/workbench-operations.test.ts)

### 2. 迁移配置子 Agent

- [x] 先在锁定的 Mastra 版本证明 `agents` 注册、委派开始与完成钩子、上下文过滤和取消传播。用一次真实委派测清事件顺序、每次模型调用的用量以及结构化结果如何回到主回合。
- [x] 把配置子 Agent 注册到主 Agent。委派开始时由 BFF 建立或续接设计会话，校验其归属与当前修订；子 Agent 使用设计会话和本轮需求，沿用已验收的配置方法与 Skill 版本。
- [x] 子 Agent 的进度、问题和方案修订映射到现有任务及设计抽屉。将委派工具纳入 Runtime 的工具检查和父回合预算，验证停止操作能取消活动子任务。
- [x] 原生链路通过后，将首页配置任务切到原生委派。过往任务可继续使用原 `taskId` 和 `designSessionId`。手动配置页和独立配置入口继续使用领域服务。

**验收。** 分别用术语翻译、行动项提取完成多轮配置。第二轮只改指定偏好，刷新后接续原方案，保存后试跑输出体现新偏好。验证并发修改冲突、取消、预算耗尽和服务重启后的可恢复状态，同时检查重复提交只生成一张卡片。框架约束通过实测确认后才切换入口。

首页通过 Mastra `agents` 注册 `agent-builder`。Mastra 委派适配器只提交任务目标和目标 ID，经现有 `design_agent` 回调进入 BFF。BFF 继续使用已有设计会话、修订校验、版本、预算、进度与操作记录。子 Agent Context 从设计会话构建，主会话的消息由委派钩子过滤。停止回合时取消信号传递到实际子模型请求。

DeepSeek Flash 完成术语翻译和行动项提取两个独立用例，分别通过多轮修改偏好、保存和独立试跑。初次验收发现模型偶尔提交无效委派参数、重复读取方案而耗尽上下文，以及两场景共享测试进程时触达运行服务预算。已明确委派参数和续接步骤，缩短返回主 Agent 的回执，云端用例各用独立测试进程，复测两项通过。本地专项覆盖刷新续接、预算耗尽、取消、重启、参数错误和修订冲突。[HTTP 集成测试](../apps/agent-cli/test/smoke/workbench-native-delegation-http.test.ts)

追加复验连续运行三批本地 Runtime 专项，每批 23 项通过，另有 37 项 BFF 专项通过。DeepSeek Flash 复测术语翻译和行动项提取，并新增发票字段提取与客服工单分类，四条链路均完成多轮设计、仅修改偏好、保存和独立试跑。四个用例分别使用隔离的服务进程与测试数据。

[主 Agent Runtime](../apps/agent-cli/src/mastra/workbench/workbench-adapter.ts) · [设计任务与父回合预算](../apps/bff/src/workbench/workbench-design-runner.service.ts) · [配置委派真实验收用例](../apps/agent-cli/test/smoke/workbench-delegation-live.test.ts) · [Mastra 子 Agent](https://mastra.ai/docs/agents/supervisor-agents)

### 3. 迁移 Workflow 设计子 Agent

- [x] 注册流程设计子 Agent，提供组件契约、固定版本目录、方案更新和图校验能力。主 Agent 通过结构化结果读取待确认问题和缺失角色。
- [x] 缺角色时创建关联的配置任务。保存卡片后核对试跑输入、状态和配置哈希，再固定并绑定 Agent 版本。角色齐备后回到原 Workflow 设计会话。
- [x] 保存时检查最新方案修订及画布冲突。流程草稿与运行结果回到首页，用户可打开现有画布细调。运行参数来自流程公开输入契约。

**验收。** 用已有版本完成串行流程，分别跑通条件两个分支和异构并行汇总；从缺角色开始完成配置、试跑、绑定及运行。核对实际执行的角色、版本和节点输出。验证试跑失败、旧配置及跨会话运行无法用于绑定。

**本地验收。** 主助手通过 Mastra `agent-workflow-designer` 委派，沿用 `design_workflow` 产品回调、任务 ID、设计修订和操作记录。DeepSeek Flash 通过四组串行审校输入、条件两支、并行两组输入和缺角色后配置、试跑、固定绑定。浏览器从真实对话设计，在刷新后从右栏续接原方案，定向改名后从右栏生成并手动修改草稿。主对话按最新修订只改流程说明，最终画布沿用同一草稿及四个节点。HTTP 回归确认手工改动与继续旧方案冲突时保留画布。

**长流程验收。** 同一真实主会话完成六级固定角色设计、三组运行和结果查询。审批场景等待约 65 秒并重启 Runtime，保留原运行 ID 和前三个节点，从审批处继续执行后三个节点。重复提交审批仍关联同一运行。Langfuse 核对到串行和并行每次两次生成、条件每次一次生成，重启后可读取恢复阶段的三次生成。

首次串行复跑在第二组输入前遇到过长摘要。现在在需要归纳时用同一批原文作一次限长重试。条件确认回合也曾因委派和草稿回执挤满窗口而中断，缩短模型侧回执后用相同对话复测通过。构建、结构和 Workflow 边界检查通过，Runtime 44 项、BFF 55 项、共享契约 39 项、Web 32 项通过。

**画布复验。** 修复首次打开草稿时端口测量遗漏导致连线消失的问题。从「出货通知复核」对话刷新后打开右栏草稿，连续两次确认普通和全屏画布均显示四个节点与三条连线。发布前浏览器回归检查了连线、草稿与发布版本对比、缺必填输入的错误码以及只读运行详情。

[串行审校 Trace](http://127.0.0.1:3300/project/orbit-runtime/traces/8c56434ba8c44441b95790e9b7bb9d5a) · [条件紧急分支 Trace](http://127.0.0.1:3300/project/orbit-runtime/traces/2f443f171b8dfaaa0c0c6a7c11e89549) · [并行 Trace](http://127.0.0.1:3300/project/orbit-runtime/traces/5228ff8b332009872622a5fe4b151919) · [审批恢复 Trace](http://127.0.0.1:3300/project/orbit-runtime/traces/94389ffeb963bb7df29015f61bfbef61)

[Workflow 工具](../apps/bff/src/workbench/workbench-workflow-tools.service.ts) · [Workflow 产品链路验收](../apps/agent-cli/test/smoke/workbench-workflow-product.test.ts)

### 4. 接入账号与个人设置

- [x] 本地主对话通过 `get_my_profile` 读取昵称和简介。用户明确要求时，`update_my_display_name` 按最新昵称修改，回复采用保存回执。
- [x] 资料页和主对话共用 `ProfileService`。页面只提交有变化的字段与对应原值。SQLite 在同一个事务中核对原值后合并。不同字段可合并，同字段冲突返回 `PROFILE_CONFLICT` 并保留页面草稿。
- [x] `get_my_theme` 和 `update_my_theme` 读取或切换深浅主题。主对话、设置页与侧栏共用 `SettingsService`，成功的对话工具回执触发 Web 重新读取。浏览器在服务端尚无主题时迁移已有浅色偏好。
- [x] `get_my_motion_preference` 和 `update_my_motion_preference` 查询或修改减少动效。开关开启时减少工作台的 CSS、Motion 和平滑滚动效果。关闭时跟随设备设置。
- [x] `get_my_interface_language` 和 `update_my_interface_language` 查询或切换简体中文、English。首批覆盖导航、工作区与会话菜单、设置页外层、主对话常用控件和附件入口。
- [x] 扩展双语覆盖到模型连接的列表、创建、编辑、验证、删除和恢复。
- [ ] 扩展双语覆盖到 Agent、Workflow 和 Skills 专业页面。

**本地验收。** 用真实 DeepSeek Flash 主对话查询昵称与简介、改昵称、由资料页接口改回，并在同一会话重新读取。Chromium 走通聊天改名后打开资料页、页面改名后返回聊天查询，以及同字段冲突后取消草稿并读取最新昵称。浏览器也验证了简介保存与同期昵称修改的合并。BFF 回归覆盖无效字段、过期原值、重放和 SaaS 路由隔离。`pnpm build`、结构与 Workflow 边界检查通过，Runtime 32 项、BFF 33 项、Web 45 项、共享契约 38 项通过。真实模型 smoke 用独立临时数据复跑两次通过。

复跑入口为 `workbench-profile-live.test.ts`，启用 `ORBIT_WORKBENCH_PROFILE_LIVE=1`，提供 `ORBIT_WORKBENCH_LIVE_MODEL` 和 `ORBIT_WORKBENCH_LIVE_CONNECTION_ROOT`。

**主题验收。** Chromium 使用真实 DeepSeek Flash 读取并切换主题，页面即时生效。设置页切回后刷新仍保留，同一主对话读取到最新值。验证旧浏览器浅色偏好迁移到空设置、保留已有语言和快捷键字段。BFF 和 Web 回归覆盖不合法主题、旧值冲突、重放和迁移条件。`pnpm build`、结构和边界检查通过，Runtime 28 项、BFF 41 项、Web 42 项、共享契约 39 项通过。

**动效验收。** Chromium 用真实 DeepSeek Flash 对话开启减少动效，设置页立即同步。检查实际 CSS 过渡时长为零，刷新仍保持开启。手动关闭后恢复常规过渡，同一对话读取到关闭，模拟设备减少动效时 CSS 过渡仍关闭。BFF 回归覆盖旧数据、布尔值校验、同字段冲突、重放及其他偏好保留。Web 试跑测试核对了直接定位结果。全量 Web 367 项、BFF 专项 81 项、Runtime 专项 36 项、共享契约 39 项通过，BFF 两项条件用例跳过。构建、仓库结构和 Workflow 边界通过。

**界面语言验收。** Chromium 在设置页切换英文并刷新，用真实 DeepSeek Flash 在同一主对话查询 `en-US`、切换回简体中文，再用英文指令切回英文。导航、设置页、主对话和附件入口同步更新，已保存的主题、动效与快捷键保留。BFF 回归覆盖旧语言值、同字段冲突和操作重放。`pnpm build`、`pnpm check:structure` 和 `pnpm check:workflow-boundaries` 通过。Web 全量 368 项、BFF 专项 82 项、Runtime 专项 36 项、共享契约 39 项通过，BFF 两项条件用例跳过。

**模型配置语言复验。** Chromium 在 390 像素视口从偏好切换到英文，经真实 BFF 和 Runtime 新增连接、验证必填错误、调用本地协议模型验证连接失败后重试、刷新、取消未保存修改、保存编辑、删除和恢复，最后切回中文。模型验证按错误码显示本地化提示，重试通过后清除上一条错误。供应商名称、模型 ID 和连接名称保持原值。通过构建、Web 全量及模型连接专项回归。[浏览器回归](../apps/bff/test/live/workspace-model-language-browser.test.ts)

**设置页复验。** 四个分类标签与内容区等宽，390 像素视口单行显示，320 像素视口两列显示。浏览器验证标签栏没有溢出，减少动效开关在深浅主题下均可辨认，键盘保存语言或动效后焦点仍在原控件。主题、语言和动效刷新后保留，设备减少动效仍生效。构建、结构、Workflow 边界检查及 368 项 Web 测试通过。

[个人资料与设置入口](../apps/bff/src/workspace/workspace.controller.ts) · [产品身份路由](../apps/bff/src/identity/identity-http.ts)

### 5. 接入 Workflow 导入

- [x] 主会话区分 Skill 包和 Workflow JSON。BFF 校验会话归属、文件结构和 24 小时有效期，模型读取附件引用与导入摘要。
- [x] 复用 Workflow 的导入预览和保存服务。右栏显示节点、连线、缺失引用与发布诊断。确认后导入为独立草稿，保留待修复引用。
- [x] 返回草稿 ID、修订和画布入口。用户和 Agent 均可按最新修订微调同一草稿，沿用已有从最新画布派生设计的入口。重放返回已导入的草稿。

**验收。** 上传并预览有效 Workflow，保存后打开画布且能继续调整。验证无效 JSON、错误附件类型、过期与跨会话引用、缺失 Agent 版本和重复导入请求。Skill 附件导入继续通过回归。

**本地验收。** Chromium 用真实 DeepSeek Flash 预览「出货复核导入」，刷新后确认导入。右栏手工改名称，主对话只改说明，草稿沿用原 ID，从修订 0 更新到 2。画布连线可见，无效 JSON 显示具体提示，缺失固定版本可导入待修复草稿且无法发布。协议测试模型也通过同一浏览器链路。服务端回归覆盖跨会话访问、过期、重复导入、旧版本 Skill 附件、BFF 重启恢复预览，以及从最新已导入草稿派生固定角色设计。

[附件契约](../packages/runtime-contracts/src/workbench-attachments.ts) · [Workflow 导入 API](../apps/bff/src/workflows/workflows.controller.ts#L54) · [附件 HTTP 回归](../apps/bff/test/smoke/workbench-attachments-api.test.ts) · [主对话浏览器回归](../apps/bff/test/live/workbench-workflow-import-browser.test.ts)

### 6. 扩展与综合验收

- [x] 验证直接工具和原生子 Agent 根据模块清单装配。移除两个设计模块的能力后，模型只看到 `list_models` 并能执行。BFF 拒绝重复注册、缺失定义或处理器的注册项。
- [x] 盘点 Agent、Workflow、Skills、模型和个人设置页面的对话直达、子 Agent 协助及专用表单入口。由模型配置表单接收连接密钥。
- [x] 综合验证从主对话导入 Workflow、配置翻译 Agent、独立试跑、发布、绑定及实际运行。覆盖人工微调、错误输入、审批时重启 Runtime、续跑和取消。
- [x] 完成独立 Agent 试跑、手动画布、普通聊天和产品 CLI 的回归，更新能力覆盖表。

**真实模型验收。** 通过主对话 HTTP 入口用 DeepSeek Flash 预览并导入含失效版本的 Workflow，完成翻译 Agent 配置、保存、独立试跑与发布。主对话将固定版本绑定到原草稿的 `translate` 节点。通过画布保存 API 改名后，原草稿到达修订 2，保留四个节点与三条连线。绑定当前支持主流程中的 Agent 节点，要求同会话的成功试跑与发布配置一致，且输出契约与原节点一致。

同一长对话输入数字 `120` 时收到 `WORKBENCH_WORKFLOW_INPUT_INVALID`，未生成运行。输入 `Orbit shipped 37 items.` 后进入人工审批。重启 Runtime 仍能读取原运行和会话资源，重复提交审批沿用同一运行，已完成的翻译节点保留首次执行结果，最终输出「译文：Orbit 出货了 37 件物品。」。用 `Orbit shipped 58 items.` 发起第二次运行，在待审批时从对话取消，结束节点保持零次执行。

首次复跑在保存卡片前收到非法 JSON 摘要，后续复跑遇到摘要与索引超出模型窗口。现在解析完整 JSON 围栏，摘要格式异常时优先使用能装入窗口的原文，必要时重试一次，并缩短主助手摘要和重复索引。随后用同一任务重跑通过。

**回归。** `pnpm build`、`pnpm check:structure` 和 `pnpm check:workflow-boundaries` 通过。Runtime 67 项、BFF 70 项、Web 368 项、共享契约 39 项、产品 CLI 2 项通过。两条 Chromium 回归覆盖附件导入、刷新后恢复并从侧栏编辑同一草稿，以及手动画布的发布前回归比较。窄屏复测发现首页草稿面板在 390 像素下移到聊天下方。统一面板宽度规则后，复测确认聊天在左、草稿在右，刷新后仍可打开并保存原草稿。

[真实模型综合回归](../apps/agent-cli/test/smoke/workbench-import-recovery-live.test.ts) · [附件与侧栏浏览器回归](../apps/bff/test/live/workbench-workflow-import-browser.test.ts) · [能力覆盖表](workbench-capability-coverage.md)

## 验证方式

每阶段交付运行 `pnpm build`、受影响模块的单元测试以及跨服务 smoke。核心链路用不同任务或输入分多批复跑，覆盖本阶段适用的失败、取消、冲突与恢复路径，记录每批结果。验收通过后，为当前阶段单独创建一次 Git 提交，再开始下一阶段。模块注册与主助手改动可用以下命令作为起点。

```bash
pnpm build
pnpm --filter @orbit/runtime-contracts test
pnpm --filter agent-bff test test/unit/workbench test/smoke/workbench-api.test.ts test/smoke/workbench-restart.test.ts
pnpm --filter agent-runtime test test/unit/mastra/workbench test/smoke/workbench-runtime.test.ts
pnpm --filter agent-web-console test src/features/workbench
pnpm check:workflow-boundaries
pnpm check:structure
```

原生委派阶段先用本地协议模型验证调用和失败行为，再用可用真实模型完成两类 Agent 配置及串行、条件和并行 Workflow。综合验收补浏览器操作、窄屏布局和刷新恢复。真实模型记录所用模型、输入、版本、运行状态与关键输出，和本地模拟结果分别记载。[现有测试和运行记录](workbench-assistant-roadmap.md)
