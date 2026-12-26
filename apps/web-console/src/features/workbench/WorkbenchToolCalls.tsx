import { useMessages } from "../../components/beui/lib/i18n";
import { workspacePreferenceCallsMessages } from "../settings/lib/workspace-messages";
import { WORKBENCH_TOOL_MAX_RETRIES, type WorkbenchOperation } from "@orbit/runtime-contracts";
import { Wrench } from "lucide-react";
import { AgentActivity } from "../../components/beui/components/agents/agent-activity";
import { workbenchStatuses } from "./workbench-statuses";

const tools: Record<string, string> = { run_space_csv: "运行空间 CSV", list_skills: "查询技能", get_skill: "读取技能状态", get_skill_attachment: "检查附件", import_skill_attachment: "本地导入技能", install_skill: "安装精确版本", bind_agent_skill: "绑定/解除固定技能", uninstall_skill: "卸载技能", test_model_connection: "测试模型连接", get_workflow_attachment: "预览 Workflow 附件", import_workflow_attachment: "导入 Workflow 草稿", bind_workflow_draft_agent: "绑定已试跑的固定版本", design_workflow: "流程子 Agent 设计", get_workflow_design: "读取流程设计", bind_workflow_role: "固定并绑定已验证角色", save_workflow_design: "生成 Workflow 草稿", abandon_workflow_design: "放弃流程设计", list_workflows: "查询工作流", get_workflow: "读取最新画布", update_workflow_draft: "微调 Workflow 草稿", run_workflow: "运行工作流", cancel_run: "取消运行", select_task: "切换当前任务", design_agent: "配置子 Agent 设计", get_agent_design: "读取当前方案", save_agent_design: "保存方案到卡片", abandon_agent_design: "放弃设计", list_models: "读取模型", list_agents: "查询 Agent", get_agent: "读取 Agent 草稿", get_agent_version: "核对固定版本", list_agent_versions: "读取版本列表", publish_agent_version: "发布 Agent 版本", create_agent: "创建草稿", update_agent: "修改草稿", test_agent: "启动 Agent 试跑", get_run: "查询运行结果" };

/** 把本轮真实调用映射到 BeUI 活动记录，不渲染工具参数或大对象结果。 */
export function WorkbenchToolCalls({ operations, running, ordinal }: {
  operations: WorkbenchOperation[];
  running: boolean;
  ordinal: number;
}) {
  const t = useMessages("workspacePreferenceCalls", workspacePreferenceCallsMessages);
  const toolLabel = (tool: string) => Object.hasOwn(workspacePreferenceCallsMessages, tool)
    ? t(tool as keyof typeof workspacePreferenceCallsMessages) : tools[tool];
  if (!operations.length) return null;
  const ordered = [...operations].sort((a, b) => a.createdAt - b.createdAt);
  const latest = ordered[ordered.length - 1]!;
  const summary = t("summary", { count: operations.length, tool: toolLabel(latest.tool) ?? latest.tool });
  return <section aria-label={t("turn", { ordinal })} className="min-w-0">
    <AgentActivity
      className="min-w-0 [&>button]:max-w-full"
      status={running ? "working" : "complete"}
      activeLabel={t("active")}
      summary={<span className="flex min-w-0 items-center gap-1.5 text-xs"><Wrench className="size-3.5 shrink-0" aria-hidden="true" /><span className="truncate">{summary}</span></span>}
      items={ordered.map(operation => ({
        id: operation.id,
        type: "trace",
        kind: "tool",
        label: <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs [overflow-wrap:anywhere]">
          <span>{toolLabel(operation.tool) ?? operation.tool}</span>
          {toolLabel(operation.tool) ? <code className="font-mono text-[11px] font-normal text-muted-foreground">{operation.tool}</code> : null}
          <span className={`font-normal ${operation.status === "failed" ? "text-destructive" : "text-muted-foreground"}`}>{Boolean(operation.retryCount) && operation.status === "running"
            ? t("retry", { count: operation.retryCount ?? 0, max: WORKBENCH_TOOL_MAX_RETRIES })
            : workbenchStatuses[operation.status]}</span>
          {Boolean(operation.retryCount) && operation.status !== "running" ? <span className="font-normal text-muted-foreground">{t("retried", { count: operation.retryCount ?? 0 })}</span> : null}
          {operation.error ? <span className="basis-full font-normal text-destructive">{operation.error.message}（{operation.error.code}）</span> : null}
        </span>,
      }))}
    />
  </section>;
}
