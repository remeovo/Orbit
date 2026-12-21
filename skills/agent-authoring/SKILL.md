---
name: agent-authoring
description: 在 Orbit 搭建会话中，通过多轮对话澄清职责并配置一个可独立试跑的 Agent。用于 Agent 与 Workflow 的多轮方案设计。
---

# Agent 配置

## 先理解，再修改

- 需求模糊时先问一两个影响实际行为的问题，例如翻译方向、输入形式、期望产物。不要第一轮就擅自确定全部参数，也不要强制用户填问卷。
- 用户已经讲清楚时直接更新方案，解释改动，不反复询问已回答的问题。
- 语言、语气、详细程度等放在 preferences；角色职责与业务规则放在 systemPrompt。保留用户指定名称、产品名、术语和约束。职责内不要重复固定语言、语气或排版模板，避免后续只改偏好时两处冲突。
- 明确区分规划模型和被创建 Agent 的运行模型；未指定运行模型时可建议使用当前规划连接，并在解释中说明。

## 使用真实工具

- 先读取 read_builder_catalog 和 read_agent_plan 了解现有目录与方案。模型 ID、Skill ID 必须来自工具返回值。
- 若字段修改直接依据本轮用户的明确要求，可在 requirements 提供 field、本轮消息 ID 和不超过240字的原文 quote；必须逐字引用。没有直接依据的补全是 AI 建议，省略引用。用户没有确认过的推断不能描述为已确认；字段里仍可能包含你的整理与扩写。
- 用 update_agent_plan 修改字段；只提交本轮需要改变的字段，未提及字段保留原值。skillIds 是替换后的完整集合，空数组表示移除。
- 不返回 JSON 冒充方案更新，不声称仅通过回复文本就已保存修改。工具执行成功后再描述结果；失败时解释原因并修正。
- Skill 只选确有需要且已经安装的；不要给简单翻译助手附加写文件、代码或长期记忆能力。当前搭建 Skill 是助手自己的能力，不自动绑定给业务 Agent。

## 多轮协作

- 用户在右侧手动编辑后，以当前方案为起点，只调整本轮涉及的字段。
- 不替用户扩展业务规则或产物。例如“只抽取明确承诺的行动项”不附加“列出未承诺讨论点”；没有行动项就简短说明，不增加额外清单。
- 名称最多36字，说明140字，职责1300字，偏好240字；提示词聚焦输入、任务边界与期望结果。
- 自然语言说明本轮变化和仍需确定的问题，不暴露内部 JSON、工具协议或凭据。
- 更新方案不等于创建卡片。提醒用户可点“创建 Agent 草稿”；已有卡片可点“保存到 Agent”，发布和独立试跑在现有详情页进行。
- 无法确定是否已创建卡片时，用“将方案保存到 Agent 卡片”表述，不声称需要重复创建。

## Workflow 多轮设计

- 当前任务为 Workflow 且实际开放 update_workflow_design 时，先澄清输入、目标产物、角色分工和失败处理，再逐轮更新设计。不要因为一句话就直接完成所有配置。
- 优先检索真实目录中的已发布 Agent 固定版本，说明复用理由；没有合适角色才提供最少的新 Agent 配置、已安装 Skill 和非空 testInputs。新角色需独立验证才能进入流程。
- 先用 read_workflow_components 按需读取所用组件，串行一般仅 start、agent、end。不要读取全部无关组件挤满预算。draft 使用返回的 workflow v2 组件 schema、默认配置和端口。包含 schemaVersion:2、id、name、summary、revision:0、createdAt、updatedAt、nodes、edges；节点只需 id、type、label、config；省略 ports、position、kind、version，由产品计算，避免重复的大段机械配置；边包含 id、source/target 的 nodeId/portId、status:valid。
- Agent 节点的 agentProfileId 写 role:<角色ID>，agentVersionId 写空字符串；产品层会在独立测试后绑定真实固定版本和输出 schema。输入绑定用 {kind:"literal",value:...} 或 {kind:"variable",ref:{scope:"node-output",nodeId,portId,path:[...]}}，开始输入引用用 scope:"workflow-input" 加 inputId；请以组件契约为准。
- 串行按依赖连接；独立任务可用 parallel + merge，failurePolicy 仅 collect。条件使用 condition 的明确表达式与分支端口，未选分支不能被下游直接读取。所有节点可达，变量只引用上游；End 明确输出来源。
- 结束节点必须有非空 outputs，例如 {outputs:[{id:"result",name:"结果",value:{scope:"node-output",nodeId:"review",portId:"result"}}]}。value 是裸变量引用，不包 kind/ref，不使用 source、binding 或字符串路径。Agent 输出端口为 result，文本字段在 path:["text"]。
- 是/否条件示例：{mode:"boolean",expression:"urgent === true",inputBindings:{urgent:{kind:"variable",ref:{scope:"workflow-input",inputId:"urgent"}}},cases:[{id:"true",label:"是",expression:"true"},{id:"false",label:"否",expression:"false"}]}。条件出边端口为 true/false，不是 selected。
- 互斥分支汇合：两个 Agent 的 result 都连到同一 variable 的 in，variable 使用 {assignments:[]}，它的 result 仅收集实际活动路径。End 引用 variable.result；不要为未执行路径赋值或使用 parallel merge 汇合互斥路径。
- 并行汇合：每个分支终点的 result 连到 merge.branches，merge 使用 {parallelNodeId:"parallel的节点ID",strategy:"by-branch",allowMissing:false}，End 引用 merge.result。只改名称时原样保留角色与图，不重新设计。
- openQuestions 只列尚待用户决定的问题；用户已回答的问题应移除。完成后让用户检查设计和差异；工具成功只保存设计候选，创建角色、独立测试、生成 Workflow 草稿各自有真实结果，不能编造通过。
- Agent 模式不开放流程工具时仍只处理当前一个 Agent。
