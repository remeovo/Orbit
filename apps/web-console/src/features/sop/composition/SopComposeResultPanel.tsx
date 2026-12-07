import { WorkspaceDisclosure } from "../../../components/controls/WorkspaceDisclosure";
import { Button } from "../../../components/beui/components/motion/button/base";
import type { ValueOrVariable } from "@orbit/workflow-core";
import type { SopComposeAgent, SopComposeResult } from "../../../api/sop-composition";

/** 展示选择理由与实际交接字段，结构通过后仍需用户检查业务语义。 */
export function SopComposeResultPanel({ result, catalog, onOpen }: {
  result: SopComposeResult;
  catalog: SopComposeAgent[];
  onOpen: () => void;
}) {
  const draft = result.draft;
  const inputs = draft?.nodes.find((node) => node.kind === "builtin" && node.type === "start")?.config.inputs ?? [];
  function bindingLabel(binding: ValueOrVariable) {
    if (binding.kind === "literal") return `固定值：${JSON.stringify(binding.value)}`;
    const ref = binding.ref;
    const path = "path" in ref && ref.path?.length ? ` → ${ref.path.join(".")}` : "";
    if (ref.scope === "workflow-input") return `运行输入：${inputs.find((input) => input.id === ref.inputId)?.name ?? ref.inputId}${path}`;
    if (ref.scope === "node-output") {
      const index = result.selections.findIndex((step) => step.nodeId === ref.nodeId);
      return `${index >= 0 ? `步骤 ${index + 1} · ` : ""}${draft?.nodes.find((node) => node.id === ref.nodeId)?.label ?? ref.nodeId} 的结果${path}`;
    }
    return "请在画布检查此引用";
  }
  return <div className="sop-compose-result" role="status">
    <h3>{result.status === "created" ? "草稿已创建，等待检查" : result.status === "needs-agents" ? "需要补充能力或 Agent" : "候选未通过校验"}</h3>
    {draft ? <><p>{draft.name} · {draft.nodes.length} 个节点。未发布，未执行。</p><p>{draft.summary}</p>
      <p className="draft-sub">结构与引用校验已通过，请继续检查所选职责和字段交接是否符合需求。</p>
      <WorkspaceDisclosure label={<>运行时需要填写的输入（{inputs.length} 项）</>} defaultOpen>{inputs.length ? <ul>{inputs.map((input) => <li key={input.id}><strong>{input.name}</strong> · {input.dataType}{input.description ? ` · ${input.description}` : ""}</li>)}</ul> : <p>无需运行输入，使用下方固定值。</p>}</WorkspaceDisclosure>
    </> : <p>未创建流程，可调整需求或版本选择后重试。</p>}
    {result.selections.length ? <ol>{result.selections.map((item, index) => {
      const version = catalog.find((agent) => agent.id === item.agentVersionId);
      const node = draft?.nodes.find((entry) => entry.id === item.nodeId);
      const bindings = node?.kind === "builtin" && node.type === "agent" ? node.config.inputBindings : {};
      return <li key={item.nodeId}><strong>步骤 {index + 1} · {item.name}{version ? ` v${version.version}` : ""}</strong><p>{item.reason}</p>
        <dl className="sop-compose-bindings">{Object.entries(bindings).map(([key, binding]) => <div key={key}><dt>{key}</dt><dd>{bindingLabel(binding)}</dd></div>)}</dl>
      </li>;
    })}</ol> : null}
    {result.missingCapabilities.length ? <ul>{result.missingCapabilities.map((item, index) => <li key={index}>{item}</li>)}</ul> : null}
    <WorkspaceDisclosure label={<>生成与校验记录（{result.attempts.length} 次）</>} defaultOpen={result.status === "invalid"}>{result.attempts.map((item) => <div key={item.attempt}><strong>第 {item.attempt} 次</strong><p>{item.diagnostics.length ? item.diagnostics.join("；") : "图结构与固定版本引用校验通过"}</p></div>)}</WorkspaceDisclosure>
    {result.candidate ? <WorkspaceDisclosure label={<>查看未通过的候选</>}><pre>{result.candidate}</pre></WorkspaceDisclosure> : null}
    {draft ? <Button variant="primary" size="sm" type="button" className="btn btn-primary btn-sm" onClick={onOpen}>打开草稿检查</Button> : null}
  </div>;
}
