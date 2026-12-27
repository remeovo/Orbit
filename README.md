# Orbit

个人 Agent 空间的开发范围、权限和部署配置见 [Agent 空间开发路线](docs/agent-space-roadmap.md)。

一体化 AI Agent 工作台：配置 Agent、管理技能、编排 Workflow、测试运行和发布版本。

当前开发顺序、阶段状态与验收标准见 [开发路线](docs/development-roadmap.md)。

本地主助手支持 Agent 与 Workflow 多轮设计、补齐并验证角色、生成可编辑草稿、实际运行 Workflow，以及 Skill JSON 暂存、导入、安装、固定绑定和试跑。模型连接可在设置页或主对话按需检测。见[工作台主助手路线](docs/workbench-assistant-roadmap.md)和[能力覆盖表](docs/workbench-capability-coverage.md)。

单 Agent 配置、AI 多轮调整、独立试跑与固定版本已完成本地验收，进入维护阶段；验收范围和回归命令见[开发路线](docs/development-roadmap.md)。本地配置助手的会话、受控工具与设计记忆策略见 [Memory / Context 说明](docs/agent-builder-memory.md)，已完成清单见[配置助手路线](docs/agent-builder-roadmap.md)；搭建接口不向共享 SaaS 开放。

## 项目结构

| 目录 | 职责 |
| --- | --- |
| `apps/web-console` | React + Vite 界面：Agent、聊天、Skill Hub、Workflow、设置 |
| `apps/desktop` | macOS 桌面宿主，随应用启动 Orbit 工作台后台 |
| `apps/orbit-cli` | 独立的 `orbit` 命令，使用产品 API 管理 Agent、会话和 Workflow |
| `apps/bff` | NestJS 产品 API，管理配置与版本，代理运行请求 |
| `apps/agent-cli` | `agent-runtime` 服务包，提供 Agent HTTP、Mastra Runtime 和 MCP 服务 |
| `apps/skill-registry` | 独立技能仓库，管理技能包、版本和下载 |
| `packages/workflow-core` | 工作流模型、节点注册、校验和编译 |
| `packages/runtime-contracts` | Agent、Workflow、Tool、Memory 运行接口 |
| `packages/service-auth` | BFF 与 Agent 服务之间的受信令牌、租户上下文和同源地址校验 |
| `skills` / `registries` | 产品内置技能与仓库种子数据 |
| `examples/python` / `examples/typescript` | 独立教学示例，不参与生产构建 |
| `docs/architecture.md` | 当前目录职责与依赖边界 |

调用链：

```text
Web / Orbit CLI → BFF → Agent Service → Runtime Ports → Mastra → 模型 / 工具 / Memory
```

Web 和 Orbit CLI 都访问 BFF 的 `/api/*`。产品层使用共享契约，Mastra 的内部类型和执行状态留在运行时适配层。生产运行时锁定为 `@mastra/core@1.52.1`。

对外 SaaS 的认证、租户隔离现状和部署要求见 [SaaS 身份说明](docs/saas-identity.md)。默认仅开放身份和个人配置接口；SaaS `/studio` 已支持登录、组织选择和受限审批工作流，预发布联调可显式启用 [受限 Workflow 入口](docs/workflow-authenticated-entrypoint.md)，生产 IdP 与部署验收仍待完成。

M2 已接通组织模型管理、固定引用、OpenBao 独立凭据、无工具 LLM 执行、SSRF 出口和调用额度，详见 [组织模型连接说明](docs/organization-model-connections.md)。两端模型开关默认关闭，目标部署验收后再显式启用。

M3 的私有/显式组织共享聊天、历史、摘要、SSE 和删除保留期见 [组织会话与 Memory](docs/organization-sessions-and-memory.md)。服务端提供独立 API，两端聊天开关默认关闭，不扩大本机工作台入口。

M4 本轮限定组织说明型技能：安全上传、独立公共/私有目录、固定发布与聊天绑定，并支持组织版本停用/恢复、撤回和未引用正文回收；SaaS 管理页提供预览、版本比较、Agent 固定绑定与私有验证聊天，公共版本通过部署 CLI 治理并记录系统操作者审计；通用文件、代码和网络执行继续关闭，详见 [说明型技能](docs/organization-instruction-skills.md)。

服务端后续开发按 [Server 开发路线与进度](docs/server-development-roadmap.md) 推进，文档包含当前状态、阶段任务、验收条件和代码入口，可在侧边栏打开并随开发更新。

服务端按进程内模块组织，现有部署和端口保持不变：

| BFF 模块目录 | 职责与依赖 |
| --- | --- |
| `workspace/` | 个人资料和界面设置，只依赖本地存储 |
| `sessions/` | 会话、聊天和消息流，只依赖 Runtime 连接 |
| `runtime-connection/` | 共享上游连接、健康检查、审计、安全和事件代理 |
| `skills/` | 技能目录、安装和校验，对 Agent 导出目录服务 |
| `agents/` | Agent 配置、版本和试跑，复用技能与工作流运行服务 |
| `workflows/`、`workflow-runs/` | Workflow 定义与运行控制，共享产品 SQLite |

`AppModule` 只组装模块和共享资源；领域模块显式声明依赖，不使用全局业务 provider。Agent 服务的 `services/chat-service.ts` 负责聊天会话和执行生命周期，`service-api/index.ts` 保留宿主门面，`mastra/` 负责模型与执行框架适配。供应商协议转换集中在 `mastra/models/`，Agent、Workflow 和子 Agent 共用模型解析。

依赖创建统一放在装配边界：

- BFF 的 `storage/` 创建本地存储和产品数据库；Agent 版本仓库单独提供，Workflow 与运行控制复用仓库契约，不重新注册 SQLite 实现。
- Agent 的 `bootstrap/app-runtime.ts` 组装配置与基础服务，`bootstrap/mastra-service.ts` 连接 Mastra 和运行端口；启动配置不携带 OpenAI 客户端。
- `AgentHost` 只接收会话存储；HTTP 领域模块显式导入运行依赖，按聊天、工具、技能、会话和事件注入所需能力。
- 会话与远程客户端复用 `runtime-contracts` 的消息类型；SDK 协议类型留在需要它们的适配或工具代码中。

## Workflow 发布前回归

在本地 Workflow 的「发布 → 发布前回归」保存用例即可启用门禁。BFF 使用已保存的草稿修订和选定的不可变基准执行同一组用例。用例支持完整输出、错误码和人工审批等待点。当前修订通过后才能发布，编辑草稿、用例或基准后须重新验证。首次发布前可直接验证草稿。既有流程可在需要时保存用例启用门禁。

## 启动

需要 Node.js 22+、pnpm 10.18.3，以及可访问的模型服务。

```bash
pnpm install --frozen-lockfile
```

可在启动后的「设置 → 模型配置」配置模型，并在 Agent 中选择。也可在 `apps/agent-cli/.env` 配置系统默认模型：

```dotenv
MODEL_ID=your-model-id
OPENAI_API_KEY=your-api-key
OPENAI_BASE_URL=https://your-model-endpoint/v1
```

分别在四个终端运行：

```bash
pnpm dev:skill-registry
pnpm dev:runtime
pnpm dev:bff
pnpm dev:web
```

| 服务 | 默认地址 |
| --- | --- |
| Web | http://127.0.0.1:5173 |
| BFF | http://127.0.0.1:3182 |
| Agent Service | http://127.0.0.1:3181 |
| Skill Registry | http://127.0.0.1:3190 |

技能仓库也可用 `pnpm docker:skill-registry` 启动。

### macOS 桌面版

运行 `pnpm build:desktop` 后可在 Finder 双击 `Orbit.app`。构建步骤、服务边界和数据位置见 [Orbit for macOS](apps/desktop/README.md)。

### Workflow 运行中心

在本地工作台左侧打开「Workflow → 运行中心」，跨流程查看发布版运行、处理人工审批、查看节点和输出。筛选器也能查看草稿及单节点试跑。发布版失败后可用原版本和输入创建新运行。启动时选用了工作区文件的运行需要回原工作区重新选择文件。Web 与 macOS 桌面端使用同一个入口。

### Workflow 执行中断后继续

本机 Runtime 重启后，可以在主对话的运行详情或「Workflow → 运行中心」继续符合条件的原运行。首版支持固定 Agent 版本的串行流程，且绑定的 Agent 不调用工具或技能。恢复点必须是持久化快照中的活动 Agent 节点。已保存的步骤结果会保留，活动步骤没有保存结果时可能重新调用模型。检查点无法核对时会拒绝恢复。等待人工审批的运行仍从原审批入口继续。

如果 Tool 节点的写入在 Runtime 退出前没有收到回执，运行详情会显示「结果待核对」。请先检查外部记录。该运行的原输入复跑入口会关闭。配置了受信归档 MCP 的本地合同流程还可在原运行点击「核对外部记录」。只有查回与原操作匹配的回执，才会继续生成报告。配置与接入约定见[外部归档核对](docs/workbench-assistant-roadmap.md#外部归档核对)。

本机串行 Workflow 已确认工具写入、且后续无工具和技能的固定 Agent 节点失败时，若检查点完整，可以在运行详情点击「重试此步骤」。原运行会沿用已保存的写入回执和节点结果。

本机顶层 collect 并行的每个分支只有一个固定版本 Agent 时，部分成功的运行可在详情中「重试失败分支」。已完成分支的结果会一起进入原运行的最终汇总。此路径要求 Agent 无工具和 Skill，且并行汇总后直接交付结果。

对于本地无工具、无 Skill 的固定 Agent 串行流程，遇到模型供应商限流（429）或 5xx 可在同一运行点击「重试模型步骤」。已完成节点的结果会保留。供应商提供 `Retry-After` 时，到期后才能重试。

### 本地 Runtime 进程接管

本地持久化 Runtime 可由命令行启动监督进程。BFF 继续使用原 Agent 地址，接替期间的请求可能暂时返回连接错误。

```bash
ORBIT_RUNTIME_FAILOVER=1 pnpm dev:runtime
```

Worker 每秒向监督进程上报心跳。连续 8 秒无心跳时，监督进程终止旧 Worker，等系统确认退出后才启动接替进程。接替进程取得同一运行目录的独占锁后，对有完整检查点、无工具与 Skill 的固定 Agent 串行流程自动续跑一次。已完成步骤沿用原结果，活动模型步骤可能再调用一次。写入结果不明确的流程沿用原核对入口。首版覆盖单台机器和同一时刻一个活跃 Worker。

### Workflow Worker 租约试跑

独立 BFF 的 `BFF_MODE=local` 支持通过 `ORBIT_WORKFLOW_WORKER_TOKEN` 启用任务队列，默认关闭。BFF 与各 Worker 从环境读取同一枚专用令牌。每个 Worker 使用单独的工作目录，并通过 `MODEL_CONFIG_FILE` 加载包含相同模型 ID 的配置。构建后，在各 Worker 的工作目录运行：

```bash
ORBIT_WORKFLOW_WORKER_URL=http://127.0.0.1:3182 \
  node /absolute/path/to/orbit/apps/agent-cli/dist/entrypoints/workflow-worker.js
```

URL 使用实际 BFF 地址。Worker 的非回环连接要求 HTTPS。带已保存修订号的完整草稿试跑可以入队，允许的 Agent 节点须固定发布版本与模型，且无工具及 Skill。默认最多 24 条未完成任务。每 4 秒续租，租约 15 秒，最多领取 3 次。取消立即撤销当前租约。Worker 下一次续租遭拒后，会向本地 Runtime 请求取消。原有 Agent HTTP 服务继续处理主对话及其它运行。

BFF 保存产品运行 ID、状态和最终节点结果。对于输入仅来自任务、字面量及上游结果的串行「开始 → 固定 Agent → 结束」草稿，Worker 在每个 Agent 执行成功后向 BFF 提交输出。接手时，Mastra 用已确认的结果重建执行上下文，只调用未确认的模型节点。旧 Worker 无法续租、写检查点或提交终态。启用此功能的任务需要新版 Worker 领取。既有任务及其他能入队的流程沿用整次重试。

运行过程的详细事件与 Mastra 原生快照仍保存在执行尝试的 Runtime 本地。已在同机独立进程以及 macOS 与 Docker Desktop Linux 虚拟机之间完成 HTTPS 断连、接管和重连验收。目标环境复测步骤见 [Worker HTTPS 演练](docs/server-development-roadmap.md#worker-https-演练)。

合同归档流程可额外在 BFF 与 Worker 设置 `ORBIT_WORKFLOW_WORKER_ARCHIVE_MCP_SERVER`。首版支持「开始 → 受信 MCP 合同归档 → 无工具和 Skill 的固定报告 Agent → 结束」。每个 Worker 的归档 MCP 服务需连接同一外部账本，并有一致的服务绑定及工具权限。BFF 在首次派发前记录操作 ID。接替 Worker 只查询同一操作的回执。回执缺失或不匹配时，运行显示「结果待核对」和操作 ID。可在主对话侧栏或运行中心点「核对外部记录」，重新排入同一运行并查询原操作 ID。收到匹配回执才继续生成报告。等待期间不占活动队列名额，原输入复跑入口关闭。[归档协议](docs/workbench-assistant-roadmap.md#外部归档核对)

### Workflow 定时运行

在本地 Workflow 的「发布 → 定时运行」选择已发布版本、每天或每周的时间和时区，填写固定 JSON 输入。计划可以暂停、恢复、删除和立即运行。定时启动的运行仍在「运行中心」查看，计划里保留最近的触发结果。

Runtime 使用 Mastra 内置调度器和 LibSQL。BFF 把持久化的到点记录交给已有发布版运行服务。超过 45 秒的迟到触发会记为错过，服务离线期间的历史时点不会批量补跑。同一计划上一条运行仍在进行或等待审批时跳过本次。macOS 关窗后服务继续运行，完全退出后停止调度。

### Agent、Skill 与 Workflow 版本评测

在本地工作台打开「评测」，用标注数据集验收一个 Agent 发布版本或比较两个固定发布版本，查看逐例结果、失败断言和原始运行。支持重复采样、从历史记录发起复测、版本化回归集、多轮对话与工具调用断言、证据导出与可配置的 CLI 质量门禁。Skill 对照会加入无目标 Skill 的一组。数据集示例、执行边界和 CLI 门禁见 [版本评测](docs/evaluations.md)。

### Orbit 产品 CLI

在仓库根目录运行 `pnpm dev` 打开命令帮助。连接到正在运行的 BFF 后，可以在终端操作 Web 工作台里的 Agent、会话和 Workflow。

```bash
pnpm --silent orbit status
pnpm --silent orbit agent list
pnpm --silent orbit session new --agent <agent-id>
pnpm --silent orbit session send <session-id> "总结这次讨论"
pnpm --silent orbit workflow list
pnpm --silent orbit workflow run <workflow-id> --version <version-id> --file inputs.json
pnpm --silent orbit run show <run-id>
```

默认连接 `http://127.0.0.1:3182`，可通过 `ORBIT_URL` 或子命令的 `--url` 指定地址。当前支持本地或单用户部署。独立安装、可用命令和脚本输出约定见 [Orbit CLI](apps/orbit-cli/README.md)。

### 本地运行观测

Orbit Runtime 支持把 Mastra 的 Workflow、Agent、模型和工具观测发送到本机 [Langfuse](https://langfuse.com/self-hosting/deployment/docker-compose)。用官方 Docker Compose 启动 Langfuse 并创建项目，将项目地址和两枚 API 密钥写入 `apps/agent-cli/.env`，然后重启 Runtime。

```dotenv
LANGFUSE_BASE_URL=http://127.0.0.1:3300
LANGFUSE_PUBLIC_KEY=your-project-public-key
LANGFUSE_SECRET_KEY=your-project-secret-key
# 可选。配置后，Workflow 运行详情可直接打开 Trace。
LANGFUSE_PROJECT_ID=your-project-id
```

在主对话右栏或「Workflow → 运行中心」的运行详情展开「执行 Trace」，查看初次执行、故障恢复和审批后的 Trace。配置项目 ID 后可直接打开本机 Langfuse，项目 ID 可从 Langfuse 项目页面的 `/project/<id>` 路径取得。根观测的 `orbitRunId` 对应 Orbit 运行 ID。导出包含调用层级、时长、状态和模型用量，业务输入输出和错误原文留在 Orbit。此配置适用于开启持久化且隐私观测模式为 `default` 的本地单用户 Runtime。生产与 SaaS Runtime 不启用本地 exporter。

## 配置与数据

| 环境变量 | 默认值 / 用途 |
| --- | --- |
| `AGENT_HTTP_PORT` | `3181` |
| `AGENT_HTTP_HOST` | 默认 `127.0.0.1`；对外监听必须配置服务令牌 |
| `AGENT_SERVICE_TOKEN` | BFF 与 Agent 服务共用的内部 Bearer 令牌；生产必填，不传给浏览器 |
| `AGENT_MODE` | 开发默认 `local`，生产强制 `saas`；SaaS 请求需携带 BFF 生成的可信租户身份 |
| `BFF_PORT` | `3182` |
| `AGENT_SERVICE_BASE_URL` | `http://127.0.0.1:3181` |
| `SKILL_REGISTRY_PORT` | `3190` |
| `SKILL_REGISTRY_SERVICE_URL` | `http://127.0.0.1:3190` |
| `SKILL_REGISTRY_ADMIN_TOKEN` | Registry 管理凭据；生产部署必须覆盖本地开发默认值 |
| `VITE_BFF_URL` | Vite `/api` 代理目标，默认 `http://127.0.0.1:3182` |
| `SKILLHUB_DATA_ROOT` | BFF 技能目录，默认 `<cwd>/.data/skills` |
| `WORKFLOW_DATA_ROOT` | 产品 SQLite 目录，默认 `<cwd>/.data/workflows` |
| `BFF_MODE` | 开发默认 `local`，生产强制 `saas`；OIDC 参数见 SaaS 身份说明 |
| `SKILL_REGISTRY_DATA_ROOT` | Registry 数据目录，默认 `<cwd>/runtime/skill-registry` |

Mastra 的 Memory 和 snapshot 使用 LibSQL，数据位于 `<cwd>/.runtime/mastra/v1/`。BFF 产品配置与 Runtime 执行状态分开存储；Skill Hub 安装目录必须与 Agent 读取目录一致。路径以服务进程工作目录为基准，切换启动方式时应显式配置共享目录。

主助手支持粘贴长文本、上传图片和文件。每条消息最多 6 个附件，每个文件不超过 8 MiB。模型按段读取 UTF-8 文本和有文本层的 PDF。模型连接开启「允许模型读取对话中的图片」后，可以把 PNG、JPEG、GIF 和 WebP 提供给支持视觉的模型。其他文件可下载原件。

附件元数据保存在 SQLite，原件在数据库旁的 `workbench-files/` 下。本地迁移或备份请同时保存数据库和附件目录。多实例部署需要共享附件时再接对象存储。

本地运行默认只统计模型 Token 用量。需要启用累计上限时，可设置 `AGENT_MODEL_SESSION_TOKEN_BUDGET` 或 `AGENT_MODEL_DAILY_TOKEN_BUDGET` 为正数，`0` 表示关闭对应限制。

模型、安全、保留期和隐私选项见 `apps/agent-cli/src/config/runtime-config.ts`。运行数据、`.env` 和凭据不提交到 Git。

## 多模型接入

本节描述本地工作台与 CLI 配置；共享 SaaS 使用上文的组织连接、OpenBao 和独立执行策略，不读取本机连接或环境模型 Key。

Agent 详情分为「配置」「试跑」「版本」三个页签；切换页签保留未保存的草稿和测试输入。配置按基本信息、职责、模型、能力和高级配置分区，场景、颜色和标签收在展示设置中。

工作台可在「设置 → 模型配置」或 Agent 的「添加模型」弹窗中选择接入方式，填写模型 ID、API 地址和 API Key。供应商目录来自当前 Mastra 版本的内置注册表，支持按名称或 ID 搜索，包括 OpenAI、Anthropic、Google、DeepSeek 等；列表最后保留「其他服务 · OpenAI 兼容」。新建时需主动选择接入方式，不默认强制使用兼容接口。原生供应商优先使用框架默认地址，也可覆盖；通用兼容服务和需要账户专属地址的供应商必须填写完整 API 地址。依赖未装配 Gateway 的条目会标记为暂不可用，目录加载失败时可重试，不使用静态列表替代。已有连接不自动切换接入方式，连接名称留空时使用模型 ID。保存后立即可供 Agent 选择，无需重启；保存连接本身不会调用模型。可在设置中编辑模型、地址与密钥；密钥留空保留原值，也可显式清除。编辑生成新修订，在 Agent 中切换至最新配置后保存并试跑；既有发布版本仍引用原修订。模型配置支持删除和恢复：删除仅将其从可选目录移除，保留凭据及已有 Agent、发布版本的引用；在「已删除配置」中恢复后可重新选择。

密钥使用本机密钥文件加密保存于 Agent 服务工作目录的 `.runtime/model-connections/`，目录不纳入 Git；备份或迁移时需要同时保留连接文件和密钥文件。公开目录、Agent 草稿和版本仅包含连接引用，不包含 API Key。本机加密不能防止拥有该目录读取权限的用户解密。

新建 Agent 的名称和职责必填，其余说明可以留空。可用能力默认不授权，内部管理工具收在高级工具中；输出默认使用内置文本契约，自定义 JSON Schema 在高级输出配置中编辑。操作标签只作展示，不执行工具或 Workflow。

独立试跑和 Workflow Agent 节点使用对应草稿或固定版本的职责、输出约束及绑定技能。未提供显式 system 指令的宿主对话继续使用默认提示词。

Agent「配置 → 高级配置 → 高级输出配置」可选择输出约束方式。默认兼容模式保持提示词约束与事后校验；「Mastra 结构化输出」将相同 Schema 交给框架，按供应商协议使用 JSON Schema、JSON 模式或受约束工具调用，最终仍校验结果。该设置随 AgentVersion 固定，修改草稿不会影响既有 Workflow。上游拒绝格式、缺失结构化结果或校验失败时明确报错，不补发提示词降级请求；节点本身已配置的失败重试仍按原策略执行。普通 CLI 和没有显式请求结构化输出的对话保持现有行为。

模型接入直接使用 Mastra 内置 `ModelsDevGateway` 和供应商注册表。Orbit 仅处理连接配置、模型别名与产品能力约束，不维护供应商 SDK 工厂或协议 Adapter。普通 Agent、Workflow LLM 节点和子 Agent 使用同一个解析入口。

标准供应商可直接填写 Mastra 的模型引用，如 `openai/gpt-4.1`、`anthropic/claude-sonnet-4-5`、`google/gemini-2.5-flash`、`deepseek/deepseek-chat`。供应商、地址及默认密钥环境变量由当前 Mastra 版本的注册表提供，实际模型可用性由供应商账户决定。

旧部署的裸模型 ID（如 `qwen-plus`）继续读取 `OPENAI_API_KEY` 和 `OPENAI_BASE_URL`（兼容 `OPENAI_BASEURL`），仅作为默认 Chat 兼容连接。配置多连接或自定义地址时，参考 [models.example.json](apps/agent-cli/models.example.json)：

```dotenv
MODEL_CONFIG_FILE=/absolute/path/to/models.local.json
MODEL_PROVIDER=qwen
MODEL_ID=writer
DASHSCOPE_API_KEY=your-key
ANTHROPIC_API_KEY=your-other-key
```

配置文件的 `providers` 定义连接：`provider` 填 Mastra 供应商 ID，`baseUrl` 和 `apiKeyEnv` 可覆盖其默认连接。通用 Chat 兼容端点填写 `provider: "openai-compatible"` 并提供 `baseUrl`；省略 `apiKeyEnv` 可连接无认证本地服务。原生协议自定义地址同样由 Mastra Gateway 解析，不通过会强制变为 Chat 协议的模型对象 `url` 字段接入。

`models` 定义模型别名及 `supportsTools`、`supportsTemperature` 约束；`providerOptions` 按框架原样下发，具体可用字段以 Mastra 内置 SDK 为准。OpenAI 的 Chat Completions 和 Responses 接口选择由供应商注册信息决定，不作为两个项目 Adapter 暴露。旧版试验配置中的 `protocol`、`includeUsage` 已移除，请改为示例中的供应商配置。修改配置后重启 Agent 服务。

流式用量统计由框架与上游共同决定：通用兼容 Gateway 不主动请求 `stream_options`，部分服务可能不返回 token 用量。未返回的用量不表示零消耗。协议接入也不保证模型支持工具或原生 JSON Schema；Agent 可显式选择 Mastra 结构化输出，工作流仍在输出后校验发布版本 schema，不自动修复格式。显式 Agent 模型与全局 `MODEL_CODING` 策略冲突时会报错。

```bash
# 无云端调用：Mastra 原生供应商工厂对接本地协议端点
pnpm --filter agent-runtime test:models
# 显式云端调用，会消耗供应商额度；使用内存测试数据
pnpm --filter agent-runtime test:models:live writer reviewer
```

MCP 客户端与服务端统一使用 `@mastra/mcp`，握手、工具 schema 转换和标准 stdio 传输交给框架。Orbit 保留信任名单、工具白名单、并发限制、鉴权状态、审批与脱敏。MCP 操作统一使用连接的 `requestTimeoutMs`，不再执行旧客户端独立的 `startupTimeoutMs` 计时逻辑。stdio 使用标准逐行 JSON，已移除历史 Content-Length 私有帧；业务错误通过标准 MCP `isError` 返回。

## 产品边界

- Agent 草稿可编辑，发布版本不可变；生产 Workflow 和 Agent 节点绑定固定版本。
- Workflow 用于构成 Agent 能力；Human Approval 是单次 run 的暂停与恢复，不建立全局审批系统。
- Mastra snapshot 是执行状态的权威来源；BFF 仅保存必要的运行投影。
- 当前开放条件分支、collect 模式 Parallel/Merge、Iteration、Loop、Subworkflow、Agent、Human Approval 和审批暂停点的重启恢复。人工审批选择「本地人工确认」，在当前 run 中批准或拒绝；组织角色和多人审批未开放。运行目录由单个 Agent 服务进程持有，不支持多个进程共同写入。本地命令行开启进程接管后，可自动续跑符合条件的固定 Agent 串行 Workflow。
- 并行节点默认等待全部分支并收集结果，最大并发受配置及平台上限 10 约束。聚合结果包含各分支的 `status` 与 `output/error`；部分分支失败后流程仍可继续，由下游条件决定补偿或汇总。按声明顺序聚合返回数组，按分支 ID 聚合返回对象。
- `parallelFailFast` 独立关闭：当前 Mastra 版本无法满足活动 sibling 的 fail-fast 取消语义。旧草稿若使用该策略，需要明确改成 collect 后再发布或试跑；父流程主动取消仍会取消活动分支。
- 条件节点可配置变量引用，默认由主表达式选择是/否；多路规则按顺序首次命中，末条可用 `true` 兜底，无命中明确失败。旧默认 true/false 形状修正为跟随主表达式，旧自定义分支保留规则语义。未选路径不会调用 Agent；汇合后需要统一数据时，可用变量节点接收实际活动路径的输入。
- Runtime 只有 Mastra，不能通过自建 fallback 引入第二套执行引擎。

主助手 W2 已提供独立 `/api/workbench` 会话与异步消息接口，Mastra 主助手可通过受控产品工具查询模型/Agent、创建或修改草稿、启动试跑、核对结果，并按用户指令发布 Agent 固定版本。新首页已切换主助手，可委派原配置子 Agent 多轮设计名称、职责、偏好和技能，查看并手工精调方案，再保存原方案和独立试跑。旧业务聊天保持原执行语义。跨任务长上下文、Workflow 与 Skill 操作也已接入。验收范围见[主助手路线](docs/workbench-assistant-roadmap.md)。本地 Agent Runtime 回调 BFF 默认 `http://127.0.0.1:3182`；BFF 使用自定义端口时，在 **Agent 服务**设置 `ORBIT_WORKBENCH_BFF_URL` 为其回环地址。两端沿用相同 `AGENT_SERVICE_TOKEN`；凭据和本轮临时授权不会进入模型上下文。主助手仅向本地模式开放。

Workflow 定义与模板使用 `/api/workflows` 和 `/api/workflow-templates`。导入使用 Workflow v2 JSON。已有数据库须采用 Workflow 表结构，并通过 `WORKFLOW_DATA_ROOT` 指定目录。部署时同步更新 Web、BFF 和 Runtime。

Agent Runtime 首次使用运行历史时会将 `.runtime/mastra/v1/mappings/workflow-runs.json` 的历史记录导入同一运行目录下的 `workflow-runs.sqlite`。原 JSON 文件会保留，之后的运行只写入 SQLite。桌面工作区备份包含新的历史数据库；回退旧版时，旧版只能读取旧 JSON 中的历史。

Agent 运行历史同样会在首次读取或写入时从 `mappings/agent-runs.json` 逐条导入 `agent-runs.sqlite`。桌面工作区备份会一并复制该数据库。回退到使用旧格式的版本时可读取原有 JSON，升级后新增的运行记录需要新版读取。

主要 BFF API：`/api/agents`、`/api/agent-versions`、`/api/sessions`、`/api/skills`、`/api/workflows`、`/api/workflow-runs`。运行控制支持查询、SSE 事件、取消和按 run 恢复。

## 开发与验证

直接阅读相关源码和测试，明确目标后实施小步修改；不要求生成 proposal、design、tasks 或归档流程。项目规则统一维护在 [AGENTS.md](AGENTS.md)。仓库不保留历史 PRD 和 OpenSpec 流程文件。当前目录与依赖边界见 [架构说明](docs/architecture.md)。

```bash
pnpm build
pnpm test
pnpm check:workflow-boundaries
pnpm check:structure
```

修改单个功能时先运行相关包测试，例如 `pnpm --filter agent-web-console test`。Agent 发布检查见 [RELEASE_CHECKLIST.md](apps/agent-cli/RELEASE_CHECKLIST.md)。

完成后汇报改动和验证结果，用户验收后才提交；不自动 push。
