# Orbit Agent 空间开发路线图

更新于 2026-12-21。个人空间已通过本地回归和用户验收。组织空间以本地验收作为本轮交付标准，涵盖目录、成员权限、固定版本、CSV 协作和 Workflow 文件产物。

## 产品目标

Orbit 是统一的主 Agent。用户在侧栏展开工作区，打开已有对话或从目录发起新对话。工作区长期保存文件和产物，也可以加入多个已发布的业务 Agent。首版每次只调用一个业务 Agent，使用用户在 Orbit 配置的模型。之后可以把已发布的 Workflow 加入同一空间。

- **对话归属。** 从工作区目录新建时自动绑定。全局新聊天可以先选工作区，未绑定的对话平铺在侧栏底部「最近」，日后可移入。移入保留会话 ID 和消息，历史附件和产物继续按原归属授权，需要共享时由用户显式保存到工作区。
- **个人协作。** 首版由个人创建工作区。Owner 管理成员和发布版本。Viewer 可查看并下载，Editor 可上传，Runner 可发起运行。对话历史默认仅创建者可见，文件和产物按空间角色授权。
- **状态。** 未发送的新对话草稿按工作区区分，已创建对话按会话 ID 保留各自草稿。本地标签页刷新恢复当前对话及目录展开位置。当前版本在同一标签页生成期间锁定切换，结束或停止后可继续切换。
- **执行。** BFF 从可信身份和会话归属校验空间、文件、角色与固定发布版本。沙箱只接收本次获准的输入。产物由 BFF 写回空间，关联发起人、执行版本和输入文件。删除由 Owner 审批，批准后移入回收站并支持恢复。

~~~mermaid
flowchart LR
  Chat[空间内的 Orbit 对话] --> Request[发起报表任务]
  Request --> BFF[BFF 校验当前会话与文件授权]
  BFF --> Sandbox[固定版本与临时 CSV 沙箱]
  Sandbox --> Artifact[空间产物与运行记录]
  Artifact --> Result[对话显示结果与下载入口]
~~~

## 交付顺序

| 阶段 | 状态 | 交付与验收 |
| --- | --- | --- |
| 1. 个人空间与 CSV 执行基础 | 已通过本地隔离环境验收 | 无组织账号可登录、自配模型、发布可绑定的 Agent。验证成员 RBAC、跨空间隔离、CSV 汇总和环比、报表复用、删除审批与恢复。提交 `2a1413d2`、`b509271c`。 |
| 2. 工作区目录与对话归属 | 已通过本地验收 | 在 BeUI 中创建目录、发起空间对话、从「最近」移入。验证刷新恢复、同空间与跨空间草稿和消息隔离、流式生成及停止后的切换。 |
| 3. 接入统一主会话 | 已通过本地验证 | 主会话支持可选的空间归属。目录、历史、归属操作统一读取主会话。验证旧数据与 SQLite 升级。 |
| 4. 接通空间资料与单次运行 | 已通过本地验收 | 在空间内上传或选用 CSV，通过 Orbit 发起一次业务 Agent 运行，显示可追踪的状态与可下载的报表，并在另一条空间对话复用。 |
| 5. 个人协作与综合验收 | 隔离环境回归和用户验收通过 | 验证个人身份、成员角色、撤权、删除与恢复、重复请求、取消与重启，以及本地到个人账号入口的完整链路。 |
| 6. 组织空间与 Workflow | 已通过本地验收 | 覆盖固定版本、审批、撤权、文件产物和 SQLite 恢复。对外部署时再验证目标 Linux 的 `runsc` 和真实模型供应商。 |

## 阶段 3 · 接入统一主会话

- 主助手的创建、列表、历史、事件和生命周期已由 `/api/workbench/sessions` 提供。主会话摘要和创建请求支持可空的 `workspaceId`。`PATCH /api/workbench/sessions/:id/workspace` 按会话修订更新归属，并在事务中校验目标空间及活动回合。目录同时展示主会话和现有 `/api/sessions` 对话。已有对话沿用原 ID、历史和 `/api/local-agent-spaces` 的归属记录。 [当前会话归属服务](../apps/bff/src/agent-spaces/local-space-conversations.service.ts) · [侧栏实现](../apps/web-console/src/features/agent-spaces/SpaceConversationTree.tsx)
- 两条分支默认都打开 `workflows.sqlite`。Agent 空间和主工作台旧库分别使用了不同含义的 `18`、`19`。迁移 `21` 按表结构识别旧库，升级旧 SOP 表名并补齐缺失的表。隔离库通过空库初始化、两种旧库升级、重启和备份恢复测试，保留已有回合、操作、会话归属、文件与产物。 [数据库迁移](../apps/bff/src/storage/migrations/workspace-integration.ts)
- 主 Agent 模块化负责工具装配、内部委派、回合和取消。空间负责会话归属、角色、文件授权与产物。联调时沿用主工作台的调用上下文和回执，BFF 根据可信会话取当前空间，重新校验传入的资源引用。阶段 5 新增了个人账号下的独立入口，复用主会话状态机和空间执行。

**本地验证。** Chrome 从目录和全局分别创建主会话，把全局对话移入后核对原 ID 和消息。用同一工作区的两条对话、另一工作区的一条对话验证草稿、消息、生成锁和停止提示的隔离，刷新后恢复选中位置。生成期间刷新会继续读取同一回合，测试确认模型请求只发送一次，并可在刷新后停止。旧对话可打开，翻页后打开旧会话继续保留已加载的目录条目。浏览器使用测试模型响应，Mastra 原生委派另通过真实本地 BFF 和 Runtime 的 HTTP 回归。

## 阶段 4 · 从对话运行 CSV 并保存报表

- 对话旁提供空间资料和产物入口，显示文件名、来源运行和下载操作。用户可以上传 CSV 或选择历史报表作为本轮输入。所有输入引用由 BFF 按空间和当前角色校验。
- 聊天始终在左，Agent 空间在右。可在标题栏收起或展开 Agent 空间，也可拖动面板左边缘调整宽度。上传的第一份文件会带入对话，也可点历史报表加入本轮。选择已发布的 Agent 后，在对话输入框描述任务并点击「运行任务」。BFF 从当前会话读取空间，使用主工作台工具回执记录运行。执行沿用该版本配置的模型和已有 CSV 沙箱。运行记录关联会话、回合、输入、执行版本和输出。 [空间运行服务](../apps/bff/src/agent-spaces/agent-space-runs.ts) · [CSV 沙箱](../apps/agent-cli/src/services/agent-space/csv-sandbox.ts)
- 在对话里显示实际返回的运行状态、审批和产物链接。运行成功时由 BFF 提交产物和结果。既有相同请求 ID 重试规则、写回前权限复查和回收站恢复继续纳入验收。

**本地验证。** Chrome 使用真实 BFF、Mastra 和 Docker `runc`。从「销售运营」目录打开两条对话，第一条上传并汇总销售 CSV，下载确认 `East,30`。第二条选择上一轮报表作为上期 CSV，下载确认 `East,33,30,10.00`。用本地模型协议测试服务验证跨空间文件拒绝、坏 CSV 原件保留、重复请求幂等、删除审批与恢复、停止时中断模型且没有产物。 [端到端测试](../apps/agent-cli/test/smoke/workspace-conversation-csv.test.ts)

## 阶段 5 · 个人协作与状态验收

- 登录个人工作台后，从「对话」继续自己的主会话，也可在 Agent 空间点击「在空间中新建对话」。对话可在有读取权限的空间之间移动，保留原会话和消息。SQLite 迁移 `23` 保存个人会话归属，旧本地会话保留原归属。空间成员仍可按角色读取共享文件和产物，只有对话创建者能读取自己的历史、事件与回合。
- 个人文本对话使用本账号选定的模型连接。CSV 运行使用空间所有者绑定的发布版本，并保存发起人。Owner 与 Runner 可运行，Owner 与 Editor 可上传，只有 Owner 能审批删除和恢复文件。[个人主会话服务](../apps/bff/src/workbench/personal-workbench.service.ts) · [空间运行服务](../apps/bff/src/agent-spaces/agent-space-runs.ts)
- 运行中撤权、解绑版本或移走输入会使本次授权失效。随后恢复权限、版本或文件也需要发起新回合。停止会中止上游请求，服务重启后活动回合显示中断，历史报表继续可读。重复请求返回同一回合。[时序验收](../apps/bff/test/helpers/personal-workbench-live.ts)
- Chrome 验证个人账号窄屏对话、收展、上传、下载、刷新与移动对话。签名会话回归验证四种角色和跨账号隔离。隔离环境使用真实 Keycloak、OpenBao、Mastra、Docker `runc` 和本地模型协议服务验证执行与时序。SQLite 测试覆盖 v22 升级、离线恢复、跨账号隔离及中断收敛。[Chrome 与权限测试](../apps/bff/test/smoke/personal-workbench.test.ts) · [存储回归](../apps/bff/test/unit/workbench/personal-workbench-storage.test.ts)

## 阶段 6 · 部署验收与后续扩展

- **目标环境验收。** 按已有决定，开发阶段以本地验收交付。在对外开放前，使用目标 Linux 的 `runsc`、目标 IdP、OpenBao 和真实模型供应商跑一次浏览器闭环。验证容器网络限制、资源上限、异常退出和残留容器回收。
- **组织空间与 Workflow。** 个人空间闭环后，加入组织归属、创建权限和成员生命周期。允许 Owner 将已发布的 Workflow 加入空间，沿用固定版本、文件授权与产物溯源。

### 部署前复验

在目标 Linux 的预发布 Docker 上运行以下命令。将示例镜像标签换成预发布实际使用的 CSV 镜像标签。Chrome 可通过 `ORBIT_BROWSER_EXECUTABLE` 指定，也可使用 Playwright 已安装的 Chromium。命令会启动隔离 Keycloak、OpenBao 和测试模型供应商，并使用临时数据库。

```bash
pnpm build
export ORBIT_AGENT_SPACE_OCI_RUNTIME=runsc
export ORBIT_AGENT_SPACE_TEST_IMAGE_ID="$(docker image inspect orbit-agent-space-csv:staging --format '{{.Id}}')"
pnpm --filter agent-runtime test test/smoke/agent-space-sandbox.test.ts
pnpm exec node scripts/run-openbao-smoke.mjs --space-run --browser
```

- 容器 smoke 检查无外网路由、只读根目录和非特权用户，并读取 Docker 返回的 CPU、内存、交换空间和进程数上限。等待容器实际运行后分别中止调用和强制结束容器，验证两次均完成回收。启动恢复用例验证当前部署的残留容器被回收，其他部署的容器仍运行。 [容器 smoke](../apps/agent-cli/test/smoke/agent-space-sandbox.test.ts)
- Chrome 用例从真实 Keycloak 登录开始，在个人空间绑定固定版本、上传两期 CSV、下载一期报表、刷新恢复历史，并在另一条对话中复用一期报表。时序用例继续验证运行中撤权、解绑、回收输入、取消与重启。 [浏览器与时序验收](../apps/bff/test/live/agent-space-personal.test.ts)

本机 Docker Desktop 使用 `runc` 已通过容器 smoke 和 Chrome 闭环，目标 Linux 的 `runsc` 结果待补。

### 目标服务验收

在预发布 `/studio` 使用目标 IdP 的个人测试账号登录。通过「模型连接」配置预发布供应商凭据，通过「Agent 配置」发布固定版本。用两份合成 CSV 在个人空间验证上期汇总 `East,30`，再在另一条对话带入上期报表并验证环比 `East,33,30,10.00`。核对目标 OpenBao 的凭据读写与供应商调用记录，记录部署版本、镜像 ID、Docker 运行时、运行结果和失败回收结果。

## 组织空间 · 归属和成员权限

- 组织管理员从组织工作台创建空间、分配角色和移除成员。空间归属从当前已验证的组织读取，SQLite v24 分开记录组织归属与创建人。组织管理员可以管理同组织内其他管理员创建的空间。其他用户需要组织业务角色和显式空间授权，空间详情按当前组织及当前授权读取。 [组织空间服务](../apps/bff/src/agent-spaces/organization-agent-spaces.service.ts)
- 添加或修改空间角色时，对方需要有仍有效的 Orbit 登录会话及当前组织的已验签角色。管理员可以随时移除空间授权。移除立即影响后续 API 请求，包括已打开空间的旧会话。IdP 的组织成员变更沿用签名后通道注销与已有会话到期。 [组织角色与撤权](organization-authorization.md)
- 使用 `BFF_SAAS_ORGANIZATION_SPACE_ACCESS=restricted` 在隔离的 SaaS 部署启用目录和成员管理，默认关闭。组织 CSV 执行需同时启用组织模型入口。

```bash
pnpm build
pnpm --filter agent-bff test test/smoke/organization-agent-spaces.test.ts test/unit/workbench/personal-workbench-storage.test.ts
pnpm exec node scripts/run-keycloak-smoke.mjs --organization-spaces
```

真实 Keycloak 浏览器用例可通过 `ORBIT_BROWSER_EXECUTABLE` 指定 Chrome，或使用 Playwright 已安装的 Chromium。用例覆盖管理员创建、成员降权、切换组织、空间成员移除和 IdP 后通道注销。 [浏览器回归](../apps/bff/test/live/organization-agent-spaces-browser.test.ts)

## 组织空间 · 固定 Agent 与 CSV 协作

- Owner 可以加入或移除本组织发布的固定 `AgentVersion`。同一 Agent 后续发布新版本时，已绑定版本保持原配置。Owner 和 Editor 可以上传 CSV，Owner 和 Runner 可以运行。组织身份还须具备 `model.use`，模型用量按当前组织和实际发起人记录。 [空间权限](../apps/bff/src/agent-spaces/agent-space-access.ts) · [运行服务](../apps/bff/src/agent-spaces/agent-space-runs.ts)
- 从「组织空间」打开工作区并新建对话，在右侧选择固定 Agent 和一至两份 CSV，输入任务后运行。共享文件、报表、运行状态和删除审批按空间权限可见。会话和回合归发起人所有，并按 `issuer`、组织和账号隔离。另一个成员可以下载报表并在自己的对话中复用。 [组织工作台](../apps/web-console/src/features/agent-spaces/OrganizationAgentSpacesPage.tsx) · [会话存储](../apps/bff/src/workbench/workbench.repository.ts)
- SQLite v25 记录运行对 Runner 授权的依赖。成员降权、移除绑定或回收输入时，相关的执行在同一事务内失效。注销或切组织会使已绑定的会话授权失效。取消和 BFF 重启会中断运行，重复提交原回合返回原状态。 [签名会话回归](../apps/bff/test/smoke/organization-space-csv.test.ts) · [真实浏览器回归](../apps/bff/test/helpers/organization-space-csv-live.ts)
- BFF 需要 `BFF_SAAS_ORGANIZATION_SPACE_ACCESS=restricted` 和 `BFF_SAAS_MODEL_ACCESS=restricted`，后者依赖 `BFF_SAAS_WORKFLOW_ACCESS=restricted`。管理并发布组织 Agent 继续使用组织 Agent 入口，由 `BFF_SAAS_CHAT_ACCESS=restricted` 启用。Agent 服务需要 `AGENT_SAAS_MODEL_ACCESS=restricted`、OpenBao 模型执行配置和固定 CSV 容器镜像。

```bash
pnpm --filter agent-bff test test/smoke/organization-space-csv.test.ts
ORBIT_AGENT_SPACE_TEST_IMAGE_ID=$(docker image inspect orbit-agent-space-csv:dev --format '{{.Id}}') \
  pnpm exec node scripts/run-openbao-smoke.mjs --organization-space-run
```

**本地验收已通过。** Chrome 登录真实 Keycloak，从组织 Agent 配置保存并发布固定版本，再在空间内绑定和上传 CSV。浏览器在 1440×900、768×1024 和 390×844 验证聊天左侧、文件面板右侧及收展。Runner 通过 OpenBao、Mastra、Docker `runc` 和本地模型协议服务下载汇总 `East,30`，刷新恢复对话后在另一会话复用报表并下载环比 `East,33,30,10.00`。模型请求只包含任务、Agent 指令和列名。模型调用中重启 BFF，原回合显示中断，未生成产物，重放仍返回原回合。

## 组织空间 · 固定 Workflow 版本

- 在组织空间详情的「空间 Workflow」中，Owner 可选择本组织已发布的版本并加入或移出，每个空间最多绑定 20 个版本。空间成员可查看绑定。发布新版本后，原绑定仍显示原版本及其发布名称。 [空间详情](../apps/web-console/src/features/agent-spaces/OrganizationSpaceWorkflows.tsx)
- 入口同时依赖 `BFF_SAAS_ORGANIZATION_SPACE_ACCESS=restricted` 与 `BFF_SAAS_WORKFLOW_ACCESS=restricted`。SQLite v26 用外键约束空间和版本的组织归属。绑定和移出写入组织审计，重复绑定同一版本只保留一条记录。 [绑定服务](../apps/bff/src/agent-spaces/organization-space-workflows.service.ts)

```bash
pnpm build
pnpm --filter agent-bff test test/smoke/organization-space-workflows.test.ts test/unit/storage/workflow-database.test.ts
pnpm exec node scripts/run-keycloak-smoke.mjs --organization-spaces
```

## 组织空间 · 从会话发起 Workflow

- Owner 在空间详情加入已发布的固定版本。执行者在空间对话右侧的「Workflow」页签按任务名称打开表单，按该版本开始节点声明填写参数，也可展开高级 JSON 输入。BFF 从会话归属解析空间，发起人需要空间 Owner 或 Runner 角色及 `workflow.run`。组织会话和直接启动共用组织请求额度。 [会话提交](../apps/bff/src/workbench/personal-workbench.service.ts)
- 运行 ID 在向 Runtime 提交前写入会话回合。重新提交原回合只返回原记录。启动待确认时用同一 ID 核对运行。聊天显示提交回执，右侧显示实际状态和输出。对话备注保留在私有历史，只有表单参数进入组织运行。 [运行面板](../apps/web-console/src/features/agent-spaces/SpaceWorkflowRunPanel.tsx)
- 取消、审批和恢复沿用组织 Workflow 的权限与运行 ID，发起人不能审批自己的运行。空间降权或移除绑定会拒绝新的提交。已受理的运行继续由 Workflow 控制面管理，可以在 BFF 重启后继续审批。 [组织 Workflow 入口](workflow-authenticated-entrypoint.md)

## 组织空间 · Workflow 文件输入与产物

- 启用组织 CSV Agent 或 Workflow 时，空间详情提供「空间文件」，成员可按文件名搜索并下载，Owner 和 Editor 可直接上传一份 UTF-8 CSV（不超过 128 KiB）。列表区分上传文件、Agent 产物和 Workflow 产物，过滤回收站中的文件。刷新和下载都沿用当前空间读取权限。 [空间文件列表](../apps/web-console/src/features/agent-spaces/OrganizationSpaceFiles.tsx)
- 右侧「Workflow」可上传或选中最多两份本空间的 CSV。Owner 和 Editor 可以上传，Owner 和 Runner 可按组织执行权限发起运行。发布版本在开始节点声明数组 `spaceFiles` 后，任务表单显示两个选文件位置。Runtime 按表单位置收到 `{ id, name, csv }`，因此两期报表可约定第一份为本期、第二份为上期。合并后的参数和文件共同遵守现有 Workflow 输入上限。 [空间文件运行](../apps/bff/src/agent-spaces/space-workflow-data.ts)
- 结束节点声明 `csv` 输出的任务，表单默认把结果保存为 `report.csv`，执行者可以改名或清空文件名。保存时成功运行的最终输出需提供字符串 `csv`。产物写回发起时的空间，可在运行详情下载，也可刷新文件列表后作为下一次输入。SQLite v27 记录来源运行，重复提交、并发刷新、审批恢复和后台补收共用同一个产物。 [运行面板](../apps/web-console/src/features/agent-spaces/SpaceWorkflowRunPanel.tsx) · [后台补收](../apps/bff/src/workflow-runs/space-workflow-reconciliation.ts)
- 处理重复任务时，在当前对话选中已成功的运行，点「沿用本次输入」。右栏带入同一个仍绑定的固定版本、原参数、CSV 选择顺序和产物文件名。核对或替换本期文件后，再点「运行 Workflow」发起新运行。旧运行的空间授权、版本和文件仍按当前权限检查。
- 带文件或产物的运行需要当前空间读取权限。发起人的空间运行权限被撤销、绑定被移出或输入进入回收站时会封存运行，停止审批和产物写回，由 BFF 尝试取消尚未结束的执行。已写回的产物作为共享空间文件管理。 [撤权逻辑](../apps/bff/src/agent-spaces/space-workflow-invalidation.ts)

### 本地验收记录

2026-12-21 从 `master` 提交 `7277e36` 构建和执行。本机使用真实 Chrome、Keycloak、OpenBao、BFF、Mastra Runtime、Docker `runc` 和本地模型协议服务，测试使用合成 CSV 和临时数据库。

| 验收 | 命令与结果 |
| --- | --- |
| 构建与边界 | `pnpm build`、`pnpm check:structure`、`pnpm check:workflow-boundaries` 通过。 |
| 数据库与权限 | `pnpm --filter agent-bff test test/unit/storage/workflow-database.test.ts test/smoke/organization-space-workflows.test.ts test/smoke/organization-space-csv.test.ts` 共 20 项通过。v26 备份离线恢复后升级到 v27，保留原有空间、成员、绑定和 CSV。 |
| Workflow 浏览器 | `pnpm exec node scripts/run-keycloak-smoke.mjs --organization-spaces` 通过。覆盖能力开关、Agent 就绪、角色映射、BFF 重启后审批、v27 恢复后下载和复用产物、跨组织拒绝与解绑后取消。 |
| Agent CSV 浏览器 | 用当前源码构建 CSV 镜像后，`pnpm exec node scripts/run-openbao-smoke.mjs --organization-space-run` 通过。核对汇总和环比 CSV、重启中断与重复请求，以及 1440×900、768×1024 和 390×844 的左右布局与右栏收展。 |

GitHub Actions 的 `Server checks` 在 Ubuntu 上继续回归两条浏览器链路。 [Linux 验收记录](https://github.com/remeovo/Orbit/actions/runs/50817768297)

### 工作台 Workflow 适配验收

2026-12-22 在独立分支 `codex/space-workflow-integration`、上游 `b85d312`，合入工作台 Workflow 基线 `4ed9686`。本地聊天仍在左侧，打开 Workflow 方案或草稿时使用同一个右侧位置，关闭后返回 Agent 空间。保留标题栏收起、展开及拖动分隔线。独立消息附件使用会话文件表，空间 CSV 仍走原有归属校验、固定版本和产物写回。

SQLite 保留原来的组织空间 v27 迁移，v28 新增会话附件索引。旧工作台的 v21 也曾用于附件，升级时凭空间表和附件表识别该版本，复用原附件索引。回归验证了旧 v21 对话与已绑定附件、组织空间 v26 及 v27 的离线备份、成员、版本绑定、原始 CSV 和外键完整性。

`pnpm build`、结构和 Workflow 边界检查通过。Web 352 项、共享契约 39 项、Runtime 33 项专项和 BFF 全包 391 项通过。BFF 默认跳过的外部环境用例另行验证其中两条组织空间浏览器链路。Chrome + Keycloak 的组织 Workflow 用例通过，覆盖固定版本、CSV 输入和产物、审批恢复和撤权。Chrome + Keycloak + OpenBao + Docker 的组织 CSV 用例通过，覆盖固定 Agent 版本、报表下载和重启中断。另以真实 DeepSeek Flash 验证本地空间中从主对话设计、确认草稿、侧栏试跑并核对固定版本，刷新后从历史打开原运行。在 1280、738、390px 下核对聊天与右栏位置，桌面实测拖宽、收起后聊天扩宽及重新展开。

### 未来对外部署时复验

1. 使用当前部署版本在目标主机备份 `WORKFLOW_DATA_ROOT` 中的产品 SQLite。按现有部署流程保管备份，并使用副本演练离线恢复。适配版 BFF 首次打开 v26 或 v27 数据库会升级到 v28，升级后运行 `pnpm --filter agent-bff workflows:health`，核对 `migrationVersion` 和已有空间、成员、固定版本及文件。回退旧版时使用升级前的 SQLite 备份。 [备份与恢复命令](server-hardening.md)
2. 在预发布 BFF 启用 `BFF_SAAS_ORGANIZATION_SPACE_ACCESS=restricted` 和 `BFF_SAAS_WORKFLOW_ACCESS=restricted`。核对 `GET /api/auth/config` 的能力开关和 `GET /api/readyz` 的就绪状态。使用实际 IdP 为发起人、独立审批人及空间外账号登录，确认 `orbit_org_roles` 从目标组织映射。 [SaaS 部署配置](saas-identity.md)
3. 在 `/studio` 上传合成 CSV，发起带审批节点的固定版本 Workflow，重启 BFF 后由第二个账号审批。核对下载内容、来源运行 ID 与产物数量，复用产物再发起一个等待审批的运行。移出绑定后确认审批返回 `409`、运行进入取消状态、产物数量不增加。空间外账号请求相关运行和文件应返回 `404`。
4. 在独立数据目录做 v27 备份恢复，保留 Agent Runtime 的运行目录，重启 BFF 并复验原审批人可以读取运行、原发起人可以下载且只有一份产物、空间外账号仍被拒绝。记录部署版本、迁移版本、两次运行 ID 与恢复验收结果。

## 本地复验入口

状态复测使用真实 Chrome 或 Ego、实际本机 BFF 与 Mastra Runtime、本地模型协议测试服务。已验证同空间和跨空间草稿、消息及选中项隔离，生成期间锁定切换，停止提示局限在当前对话。本地模式和个人账号入口都已验证从统一主会话运行 CSV 与复用产物。

```bash
pnpm build
pnpm --filter agent-web-console test
pnpm --filter agent-bff test test/smoke/server.test.ts test/smoke/agent-space-members.test.ts test/unit/storage/workflow-database.test.ts
pnpm --filter agent-runtime test test/unit/service-api test/smoke/nest-host-compatibility.test.ts
```

浏览器用例需在构建后将 `ORBIT_BROWSER_EXECUTABLE` 设为本机 Chrome 可执行文件的路径。阶段 4 的浏览器与 Docker 用例可以单独运行。

```bash
docker build -t orbit-agent-space-csv:dev ops/agent-space
ORBIT_AGENT_SPACE_TEST_IMAGE_ID=$(docker image inspect orbit-agent-space-csv:dev --format '{{.Id}}') \
  pnpm --filter agent-runtime test test/smoke/workspace-conversation-csv.test.ts test/smoke/agent-space-sandbox.test.ts
```

手动体验时，本地 BFF 和 Agent 使用相同的 `AGENT_SERVICE_TOKEN`。Agent 设置 `ORBIT_AGENT_SPACE_IMAGE_ID` 为上述镜像 ID，本地用 `ORBIT_AGENT_SPACE_OCI_RUNTIME=runc`。在 Agent 配置页用已配置模型保存并发布版本，再从工作区目录新建对话，在右侧 Agent 空间上传或选择文件。

阶段 5 的时序回归可使用同一镜像执行。

```bash
ORBIT_AGENT_SPACE_TEST_IMAGE_ID=$(docker image inspect orbit-agent-space-csv:dev --format '{{.Id}}') \
  pnpm exec node scripts/run-openbao-smoke.mjs --space-run
```

## 原版个人空间验收记录

**第 1 步已通过隔离环境验收。** 使用真实 Keycloak 和 OpenBao，从无组织账号登录开始，通过 BFF 保存个人 API Key、创建 Agent 并发布版本。验证另一账号无法读取和引用该模型，以及 OpenBao 写入凭据无法读取密钥，独立读取凭据可以按固定版本读取。模型供应商调用在运行阶段验收。

复验命令为 `pnpm exec node scripts/run-openbao-smoke.mjs --personal`。第一阶段提交为 `2a1413d`。

**第 2 步已通过空间权限验收。** BFF smoke 使用独立的登录会话验证空间默认私有、两个空间分别授权、Owner 只能绑定自己的已发布 Agent，以及 Viewer、Editor 和 Runner 的读取、上传、运行权限。用同一会话复验降权和撤权立即生效。Chrome 验证成员降权后刷新会更新页面权限，移除后刷新会清除详情和空间列表项。

复验使用 `pnpm --filter agent-bff test test/smoke/agent-space-members.test.ts`。设置 `ORBIT_BROWSER_EXECUTABLE` 可一并运行 Chrome 场景，先执行 `pnpm build` 生成页面构建产物。Runner 测试使用受控 Agent 响应检查运行入口的授权，实际 CSV 执行属于第 3 步。

**第 3、4 步已通过隔离环境验收。** 使用真实 Keycloak、OpenBao、Agent Service 和 Docker 容器，供应商响应由本地 HTTPS 协议测试服务提供。验证自配模型调用、汇总、历史产物复用和环比，坏 CSV 保留原件且不生成产物，删除须由 Owner 批准且可从回收站恢复。两期大额报表的环比结果为 10.00%，分组仍可正确匹配。Chrome 单独验证了页面上传、运行和下载。

构建 CSV 镜像后，将镜像 ID 设置为 `ORBIT_AGENT_SPACE_TEST_IMAGE_ID`，运行 `pnpm exec node scripts/run-openbao-smoke.mjs --space-run`。

**第 5 步的本机验证已通过，目标环境验收待完成。** 在模型请求挂起时重启 BFF，验证上游连接及时关闭，原运行标记为中断且没有产物，重新发起可成功生成报表。已生成报表、恢复的文件和运行记录仍可读取，未授权账号仍被拒绝。SQLite 拒绝缺少空间表的备份。Docker 回收测试确认只清理当前部署的残留容器。本机使用 runc 和本地模型协议测试服务。

## 原版个人空间的隔离环境启动

1. BFF 设置 `BFF_SAAS_PERSONAL_ACCESS=restricted`。IdP 需支持无组织用户完成 OIDC 登录。现有组织用户可通过归属选择进入个人工作台。
2. 模型沿用现有 OpenBao 配置和模型出口。BFF 额外设置 `OPENBAO_PERSONAL_MODEL_TOKEN_FILE`，仅授予个人数据路径的创建权限。Agent 执行 Token 需要读取这个路径。路径格式为 `personal/<sha256(JSON.stringify([issuer, tenantId]))>/models/<随机凭据名称>`。更新模型连接时重新输入 API Key，已有发布版本继续引用原模型修订。
3. 执行 `docker build -t orbit-agent-space-csv:dev ops/agent-space`，从 `docker image inspect` 取得镜像 ID。Agent 设置 `ORBIT_AGENT_SPACE_IMAGE_ID` 和 `ORBIT_AGENT_SPACE_OCI_RUNTIME=runsc`。本地开发可用 `runc` 验证固定程序。
4. Agent 继续启用 `AGENT_SAAS_MODEL_ACCESS=restricted`、`MODEL_CONTROL_BASE_URL` 和现有的 OpenBao 执行凭据。容器由单机 Agent 管理，启动时回收残留容器。
5. 在同一维护窗口备份产品 SQLite 和 OpenBao。恢复后验证原账号仍可下载产物、用原发布版本发起运行，且其他空间仍无法访问文件。

目标环境的验收安排见「阶段 6」。
