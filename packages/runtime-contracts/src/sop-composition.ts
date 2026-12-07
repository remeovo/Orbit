import type { ValueOrVariable, WorkflowDiagnostic, WorkflowDraft, WorkflowInputDefinition, WorkflowJsonSchema } from "@orbit/workflow-core";

/** 包括版本摘要和诊断回灌的单次规划上下文字符上限。 */
export const SOP_COMPOSITION_CONTEXT_LIMIT = 80_000;

/** 规划可见的固定 Agent 摘要；不包含模型凭据或框架对象。 */
export type SopComposeAgent = {
  id: string;
  agentProfileId: string;
  version: number;
  name: string;
  description: string;
  instructions: string[];
  outputSchema: WorkflowJsonSchema;
};

/** 首版只支持已有 Agent 的有序串行计划，图与端口由服务端构建。 */
export type SopComposePlan = {
  name: string;
  summary: string;
  inputs: WorkflowInputDefinition[];
  missingCapabilities: string[];
  steps: Array<{ id: string; agentVersionId: string; reason: string; inputBindings: Record<string, ValueOrVariable> }>;
};

/** 请求主 Agent 规划；AgentVersion ID 必须来自用户当前可访问目录。 */
export type SopComposeInput = { requirement: string; modelId: string; agentVersionIds: string[] };

/** 一次模型规划的受限上下文；诊断用于有限次修正，不能执行业务工具。 */
export type SopComposeGenerationInput = {
  requirement: string;
  modelId: string;
  agents: SopComposeAgent[];
  previousCandidate?: string;
  diagnostics?: string[];
};

/** 每次候选都保留校验结论，失败不会写入产品草稿。 */
export type SopComposeAttempt = { attempt: number; diagnostics: string[] };

/** 用户可检查的规划结果。只有 created 才表示已经新建并校验草稿。 */
export type SopComposeResult = {
  status: "created" | "needs-agents" | "invalid";
  attempts: SopComposeAttempt[];
  draft?: WorkflowDraft;
  selections: Array<{ nodeId: string; agentVersionId: string; name: string; reason: string }>;
  missingCapabilities: string[];
  diagnostics: WorkflowDiagnostic[];
  candidate?: string;
};
