import type { WorkflowDraft, WorkflowNodeRunSnapshot, WorkflowRunSnapshot } from "@orbit/workflow-core";
import { selectRunTraces } from "../workflow/runs/run-trace";

/** 展示时间线上一个顶层节点实际执行时的输入、输出和版本。 */
export function WorkbenchRunNodeDetails({ id, step, run, definition }: {
  id: string; step: WorkflowNodeRunSnapshot; run: WorkflowRunSnapshot; definition?: WorkflowDraft | null;
}) {
  const trace = selectRunTraces(run, [], definition ?? { nodes: [] }).find(item => (
    item.nodeId === step.nodeId && item.attempt === step.attempt && !item.instanceId
  ));
  const agent = trace?.agentVersion;
  const sections = [
    { label: "节点输入", value: step.input, empty: "暂无节点输入记录。" },
    { label: "节点输出", value: step.output, empty: "暂无节点输出记录。" },
    ...(step.error?.details ? [{ label: "错误详情", value: step.error.details }] : []),
  ];
  return <div id={id} className="workbench-node-details mt-2 grid min-w-0 gap-3 rounded-lg border border-border bg-card p-3 text-xs">
    {agent ? <dl className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
      <div><dt className="inline font-medium">Agent 固定版本</dt><dd className="ml-2 inline font-mono">v{agent.version}</dd></div>
      <div><dt className="sr-only">版本 ID</dt><dd className="font-mono text-muted-foreground">{agent.id}</dd></div>
      {agent.modelId ? <div><dt className="sr-only">模型</dt><dd className="text-muted-foreground">{agent.modelId}</dd></div> : null}
    </dl> : null}
    {sections.map(({ label, value, empty }) => <section aria-label={label} className="grid min-w-0 gap-1" key={label}>
      <h4 className="font-medium">{label}</h4>
      {value === undefined ? <p className="text-muted-foreground">{empty}</p> :
        <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded-md bg-muted/40 p-2 font-mono [overflow-wrap:anywhere]" tabIndex={0}>{JSON.stringify(value, null, 2)}</pre>}
    </section>)}
  </div>;
}
