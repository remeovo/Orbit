# Agent、Skill 与 Workflow 版本评测

桌面和本地 Web 的「评测」可验收一个 Agent 发布版本，也可对照发布版本。每次实验冻结输入用例、断言、评分器版本、对象版本和内容哈希。单版验收需要全部用例通过，任一断言失败时门禁返回 `blocked`。版本对比在候选用例从通过变为失败时返回 `blocked`。尚未完成且未确认失败时返回 `pending`。完成后仍有执行或评分异常、取消，且未确认失败时返回 `inconclusive`。未检出退步的报告仍保留两边都失败的用例。

```mermaid
flowchart LR
  UI[工作台或 CLI] --> API[BFF 评测 API]
  API --> DB[(SQLite 数据集、实验、任务与证据)]
  DB --> Job[评测任务处理]
  Job --> Allow[固定版本校验]
  Allow --> Runs[现有 WorkflowRunsService]
  Runs --> Mastra[Mastra Runtime]
  Mastra --> Snapshot[运行快照与节点结果]
  Snapshot --> Score[确定性评分器]
  Score --> DB
```

- **Agent** 复用独立试跑，保持输出契约和 Skill 绑定规则。试跑返回 `result`，评测对其中的业务 JSON 执行断言。
- **Skill** 提供基线、候选和无目标 Skill 三组。以同一 Agent 的两个发布版本为输入，只允许目标 Skill 的固定绑定变化，无 Skill 组通过服务端派生临时执行快照。正式 Agent 版本和技能目录均由原领域管理。
- **Workflow** 复用固定发布版本启动，并对最终输出评分。首版开放开始、结束、Agent、LLM、条件、模板、变量与并行汇合节点。变量引用限制在受支持的流程上下文。
- **任务恢复** 由 SQLite 先保留运行 ID 并声明任务，再启动 Runtime。BFF 重启后查询同一个 run。启动结果不明确时保留原运行 ID 并等待核对，避免重新发起模型调用。每次只接收一批，每批最多 30 条用例，按用例交替跑各组。结束前可以停止，已完成的结果会保留。
- **首版范围** 评测在本地工作台开放。Agent 需要显式模型且未授权工具，Workflow 不开放副作用节点、宿主凭据引用、审批、子流程或循环。工具夹具、多轮聊天、定时复测、token 用量汇总和强制发布门禁是后续范围。更换上游模型供应商或其模型实现可能改变实际结果。

## 单版验收 Agent

从 Agent 详情打开「版本评测」，选择「单版验收」。只有一个可评测版本时会自动选中。导入或粘贴 JSON 数据集后，界面会显示该版本的模型、输出模式、用例数和计划运行次数。每条用例运行一次。

报告保留版本、模型和输出模式，并把断言失败排在逐例列表前面。执行异常、评分异常和取消会单独显示。打开用例可查看断言预期和实际值，再进入运行详情查看原始输出。

## 评测记录

「评测」按时间列出已保存的运行，每行是一批评测。点击名称查看固定版本、数据集与实际结果。返回列表可以打开其他记录，重启后也可以继续查看。列表支持翻页读取旧记录。

## 左右对比 Agent 版本

在「版本对比」给同一个 Agent 选择基线和候选发布版本。打开记录后，选择左侧用例。在同一页的回答区，左侧是基线，右侧是候选。「回答对比」按输出字段对齐并标记变化。「原始 JSON」提供两侧完整的结果 JSON，「断言」可查看两侧的预期值、实际值和通过状态。失败版本没有通过输出契约时，可从已保留的执行事件读取模型原文。

## 配置差异与运行差异

打开版本对比记录，在报告顶部选「配置差异」。按记录中的版本 ID 与内容哈希读取两份发布快照。Agent 可查看提示词、模型引用、Skill 绑定、工具策略和输出契约。Skill 对照展示宿主 Agent 的配置，Workflow 对照展示已发布的节点、连线和元数据。发布快照不可用时，配置差异会显示读取错误。

选定用例后，打开「运行差异」查看基线与候选的结果状态、断言通过数、单次耗时及输出。两侧的 JSON 按稳定键顺序展开，数组顺序保留。红色 `−` 标记基线行，绿色 `+` 标记候选行。默认仅显示变化，选择「显示完整内容」可以看上下文。Skill 的无 Skill 组结果可在逐例报告查看。

## 用会议纪要验证 Skill 变更

1. 配置一个无工具 Agent，使用显式模型。让它读入 `notes`，返回 `owner` 和 `evidence`，其中 `owner` 可为字符串或 `null`。约定未分配、同名歧义和未确认时返回 `null`，`evidence` 使用原文短引句。
2. 发布两份说明型 Skill，再发布绑定对应 Skill 版本的两份 Agent 配置。保留宿主模型、职责、输出契约和其他绑定。
3. 在「评测 → 新建评测 → Skill」选择两版宿主 Agent 并填写 Skill ID，导入或粘贴 [开发集](../examples/evaluations/meeting-actions-development.json)。点击用例查看断言预期和实际值，选「查看运行」定位原始输出。
4. 修改后跑 [留出集](../examples/evaluations/meeting-actions-holdout.json)。示例合计 30 条合成标注，测明确归属、未分配、撤销、交接和同名歧义。`quote` 检查引文是否出现在原文。它的结果并不能证明引文支持结论，因此要同时检查 `owner` 并抽检证据相关性。

数据集的 `equals` 按 JSON 值判定，字段缺失和显式 `null` 各自有独立含义，路径 `[]` 表示完整输出。`quote` 按 `input` 指定用例里的原文字段。一个用例的所有断言通过才记为通过。项目的协议测试使用固定模型响应验证评测链路，真实模型实验需要另行运行并记录条件与结果。

## CLI

`eval start` 接收包含 `name`、`target` 和 `dataset` 的 JSON 对象，单版验收的 `target` 为 `{ "kind": "agent", "mode": "single", "id": "<agent-id>", "candidate": "<agent-version-id>" }`。版本对比的 `target` 包含 `kind`、对象 `id`、`baseline` 和 `candidate` 版本 ID。Skill 目标的对象 ID 是宿主 Agent ID，还需要 `skillId`。`dataset` 使用上面的示例文件结构。

```sh
pnpm --silent orbit eval start --file experiment.json
pnpm --silent orbit eval show <evaluation-id>
pnpm --silent orbit eval gate <evaluation-id>
```

门禁命令在标准输出保留 JSON。退出码 `0` 表示验收通过或未检出退步，`3` 表示验收未通过或检出退步，`4` 表示尚未完成或证据不足。评测费用按实际启动的模型调用计算。
