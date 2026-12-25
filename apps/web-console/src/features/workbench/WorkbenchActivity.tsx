import { isWorkbenchContextError, type WorkbenchResource, type WorkbenchSessionView, type WorkbenchTurn } from "@orbit/runtime-contracts";
import { workbenchStatuses as statuses } from "./workbench-statuses";
import { WorkbenchRunReceipt } from "./WorkbenchRunReceipt";
import { Button } from "../../components/beui/components/motion/button/base";

/** 在发起操作的回合下展示方案、产物和恢复提示。 */
export function WorkbenchActivity({ session, turn, active, onDesign, onAgent, onRun, onWorkflow, onSkill, onSpaceRun }: {
  session: WorkbenchSessionView; turn: WorkbenchTurn; active: boolean;
  onDesign: (taskId: string) => void; onAgent: (id: string) => void; onRun: (id: string) => void;
  onWorkflow: (id: string) => void; onSkill: (id: string) => void; onSpaceRun?: () => void;
}) {
  const operations = session.operations.filter(operation => operation.turnId === turn.id);
  const tasks = session.tasks.filter(task => task.turnId === turn.id && task.designSessionId && !task.abandoned);
  const resources = new Map<string, WorkbenchResource>();
  for (const operation of operations) {
    if (operation.status !== "succeeded") continue;
    for (const resource of operation.resources) resources.set(`${resource.type}:${resource.id}`, resource);
  }
  const savedDesign = operations.some(operation => operation.tool === "design_agent" && operation.status === "succeeded" && operation.result?.plan);
  const savedAgent = operations.some(operation => operation.tool === "save_agent_design" && operation.status === "succeeded"
    && operation.resources.some(resource => resource.type === "agent"));
  const contextLimited = isWorkbenchContextError(turn.error?.code);
  const runStarted = turn.error?.code === "WORKBENCH_MODEL_FAILED" && [...resources.values()].some(resource => resource.type === "run");
  const savedNotice = savedAgent ? "Agent 卡片已保存，可直接打开。" : savedDesign ? "配置方案已保存，可点击「查看方案」继续。" : "";
  const showError = turn.error && !((contextLimited || runStarted) && turn.reply);
  if (!resources.size && !tasks.length && !showError && !onSpaceRun) return null;

  return <section aria-label={`第 ${turn.ordinal} 轮操作与结果`} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 text-sm">
    {onSpaceRun ? <Button className="justify-self-start" variant="outline" size="sm" onClick={onSpaceRun}>查看运行记录</Button> : null}
    {tasks.map(task => <div key={task.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border bg-muted/25 py-1.5 pl-3 pr-1.5">
      <div className="min-w-0 flex-1">
        <p className="font-medium">{task.kind === "workflow-design" ? "Workflow 方案" : "Agent 方案"} <span className="text-xs font-normal text-muted-foreground">· {statuses[task.status]}</span></p>
        <p className="truncate text-xs text-muted-foreground" title={task.goal}>{task.goal}</p>
      </div>
      <Button variant="ghost" size="sm" onClick={() => onDesign(task.id)}>查看方案</Button>
    </div>)}
    {[...resources.values()].map(resource => {
      if (resource.type === "run") {
        const launch = operations.find(operation => operation.resources.some(item => item.type === "run" && item.id === resource.id));
        const initialStatus = typeof launch?.result?.status === "string" ? launch.result.status : undefined;
        return <WorkbenchRunReceipt key={resource.id} id={resource.id} title={launch?.tool === "test_agent" ? "Agent 试跑" : "Workflow 运行"}
          initialStatus={initialStatus} active={active} onOpen={() => onRun(resource.id)} />;
      }
      const action = resource.type === "agent" ? onAgent : resource.type === "workflow" ? onWorkflow : onSkill;
      const label = resource.type === "agent" ? "打开 Agent" : resource.type === "workflow" ? "在侧栏编辑 Workflow" : "查看 Skill";
      return <div key={`${resource.type}:${resource.id}`}><Button variant="outline" size="sm" onClick={() => action(resource.id)}>{label}</Button></div>;
    })}
    {showError ? <p role="status" className="text-xs text-muted-foreground">
      {runStarted ? "已启动运行，可打开结果查看最新状态。" : contextLimited ? savedNotice || "这一步暂时未完成。刚才的消息已保留，你可以在当前会话继续。" : `${statuses[turn.status]} · ${turn.error!.message}（${turn.error!.code}）`}
    </p> : null}
  </section>;
}
