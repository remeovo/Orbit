/** 空间成员权限。Owner 可管理空间成员。 */
export type AgentSpaceRole = "owner" | "viewer" | "editor" | "runner";

/** 当前成员可见的空间和邀请身份。 */
export type AgentSpace = { id: string; name: string; role: AgentSpaceRole };
export type AgentSpaceMember = { subject: string; role: Exclude<AgentSpaceRole, "owner"> };
/** 组织空间归属当前组织，创建者独立于当前访问角色。 */
export type OrganizationAgentSpace = AgentSpace & { organizationId: string; createdBy: string };
export type OrganizationAgentSpaceDetail = OrganizationAgentSpace & { members: AgentSpaceMember[] };

export type AgentSpaceBinding = { versionId: string; name: string; version: number };
/** 组织空间固定绑定一个已发布的 Workflow 版本。 */
export type SpaceWorkflowBinding = AgentSpaceBinding & { workflowId: string };

/** Owner 可加入的 Workflow 发布版本，按发布时间倒序分页。 */
export type SpaceWorkflowVersionPage = { items: SpaceWorkflowBinding[]; nextCursor?: string };

export type AgentSpaceFile = { id: string; name: string; size: number; trashed: boolean; runId: string | null; workflowRunId?: string };
export type AgentSpaceRun = {
  id: string;
  subject: string;
  versionId: string;
  sessionId?: string | null;
  turnId?: string | null;
  inputIds: string[];
  status: "running" | "succeeded" | "failed" | "waiting";
  outputId: string | null;
  deleteId: string | null;
  error: string | null;
};

export type AgentSpaceDetail = AgentSpace & {
  organizationId?: string;
  members: AgentSpaceMember[];
  agents: AgentSpaceBinding[];
  files: AgentSpaceFile[];
  runs: AgentSpaceRun[];
};

/** 用户明确授权给一轮主会话的固定版本及输入顺序。 */
export type AgentSpaceRunSelection = { versionId: string; inputIds: string[] };

/** 服务间传输的是获准的文件内容与固定 Agent 配置。 */
export type AgentSpaceExecution = {
  runId: string;
  reference: string;
  instructions: string[];
  task: string;
  files: { id: string; csv: string; generated?: boolean }[];
};

export type AgentSpaceExecutionResult = { csv: string } | { deleteId: string };
export const AGENT_SPACE_CSV_BYTES = 128 * 1024;

/** Server-owned directory and conversation assignments for the current workbench. */
export type AgentSpaceNavigation = {
  spaces: AgentSpace[];
  conversations: { sessionId: string; workspaceId: string }[];
};
