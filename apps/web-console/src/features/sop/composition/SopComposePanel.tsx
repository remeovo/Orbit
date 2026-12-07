import { Checkbox } from "../../../components/beui/components/motion/checkbox";
import { WorkspaceSelect } from "../../../components/controls/WorkspaceSelect";
import { Button } from "../../../components/beui/components/motion/button/base";
import { useEffect, useRef, useState } from "react";
import { ApiRequestError } from "../../../api/client";
import type { WorkflowDraft } from "@orbit/workflow-core";
import { composeSopDraft, fetchSopComposeCatalog, type SopComposeAgent, type SopComposeResult } from "../../../api/sop-composition";
import { fetchModelConnections, type ModelConnectionCatalog } from "../../../api/model-connections";
import { getErrorMessage } from "../../../lib/errors/error-factory";
import { SopComposeResultPanel } from "./SopComposeResultPanel";
import "./composition.css";

/** 需求、可选版本、生成诊断分区展示；成功草稿仍需用户手动试跑和发布。 */
export function SopComposePanel({ initialRequirement = "", onClose, onCreated, onOpen }: {
  initialRequirement?: string;
  onClose: () => void;
  onCreated: (draft: WorkflowDraft) => void;
  onOpen: (draft: WorkflowDraft) => void;
}) {
  const [requirement, setRequirement] = useState(initialRequirement);
  const [modelId, setModelId] = useState("");
  const [catalog, setCatalog] = useState<SopComposeAgent[]>([]);
  const [models, setModels] = useState<ModelConnectionCatalog | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<SopComposeResult | null>(null);
  const [revision, setRevision] = useState(0);
  const [showHistory, setShowHistory] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => { request.current?.abort(); }, []);
  useEffect(() => {
    let active = true;
    setLoading(true); setError("");
    void Promise.all([fetchSopComposeCatalog(), fetchModelConnections()]).then(([agents, modelCatalog]) => {
      if (!active) return;
      setCatalog(agents); setModels(modelCatalog); setSelected([]);
    }).catch((cause) => {
      if (!active) return;
      setError(cause instanceof ApiRequestError && cause.status === 404
        ? "当前服务尚未提供快速生成。你可以通过「新建流程」手动编排。"
        : getErrorMessage(cause));
    })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [revision]);
  async function generate() {
    if (request.current || busy || loading || !requirement.trim() || !modelId || !selected.length) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setError(""); setResult(null);
    try {
      const generated = await composeSopDraft({ requirement: requirement.trim(), modelId, agentVersionIds: selected }, controller.signal);
      if (controller.signal.aborted) return;
      setResult(generated);
      if (generated.status === "created" && generated.draft) onCreated(generated.draft);
    } catch (cause) { setError(controller.signal.aborted ? "已停止生成。可调整需求后重试；若停止前草稿已保存，可在工作流列表查看。" : getErrorMessage(cause)); }
    finally { request.current = null; setBusy(false); }
  }
  const latestIds = new Set(catalog.filter(agent => !catalog.some(other => other.agentProfileId === agent.agentProfileId && other.version > agent.version)).map(agent => agent.id));
  const visibleCatalog = showHistory ? [...catalog].sort((a,b) => a.agentProfileId.localeCompare(b.agentProfileId) || b.version-a.version) : catalog.filter(agent => latestIds.has(agent.id));
  const modelOptions = [...(models?.connections.map((item) => ({ value: item.reference, label: `${item.name} · ${item.modelId}` })) ?? []), ...(models?.configuredModels.map((id) => ({ value: id, label: id })) ?? [])];
  if (models?.defaultModel && !modelOptions.some((item) => item.value === models.defaultModel)) modelOptions.unshift({ value: models.defaultModel, label: `系统默认 · ${models.defaultModel}` });
  return (
    <section className="sop-compose" aria-labelledby="sop-compose-title" aria-busy={busy}>
      <header className="sop-compose-heading"><div><h2 id="sop-compose-title">快速生成串行草稿</h2><p>此入口仅做单次生成；多轮 SOP 共同设计尚在后续阶段。从已有 Agent 版本组合串行流程，先生成草稿，再检查与试跑。</p></div><Button variant="ghost" size="sm" type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={onClose}>关闭</Button></header>
      <fieldset disabled={busy || loading || result?.status === "created"}>
        <div className="sop-compose-brief">
          <label htmlFor="compose-requirement">要完成什么任务？</label>
          <textarea id="compose-requirement" className="input" value={requirement} rows={4} maxLength={4000} placeholder="例如：将英文资料翻译成中文，再核对术语与遗漏，最后整理成报告。" onChange={(event) => setRequirement(event.target.value)} />
          <label htmlFor="compose-model">规划使用的模型</label>
          <WorkspaceSelect id="compose-model" className="input" value={modelId} onValueChange={selectedValue => setModelId(selectedValue)}><option value="">请选择模型连接</option>{modelOptions.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</WorkspaceSelect>
          {!loading && !error && !modelOptions.length ? <p className="draft-sub">还没有可用模型，请先到「设置 → 模型配置」添加。</p> : null}
        </div>
        <div className="sop-compose-agents"><h3>允许使用的 Agent 版本 <span>{selected.length}/24</span></h3><p className="draft-sub">只选择与任务相关的版本，避免把无关能力带入流程。</p>
          {!loading && !error && !catalog.length ? <p>还没有已发布版本。请先创建 Agent、独立试跑并发布版本。</p> : null}
          <div className="sop-compose-version-list">{[...new Set(visibleCatalog.map(agent => agent.agentProfileId))].map(profileId => <section className="sop-compose-agent-group" key={profileId}><h4>{catalog.find(agent => agent.agentProfileId === profileId)?.name} <small>来源 {profileId.slice(0, 8)}</small></h4>{visibleCatalog.filter(agent => agent.agentProfileId === profileId).map(agent => <label className="sop-compose-version" key={agent.id}><Checkbox as="span" aria-label={`选择${agent.name} v${agent.version}`} checked={selected.includes(agent.id)} disabled={!selected.includes(agent.id) && selected.length >= 24} onCheckedChange={checked => setSelected(current => checked ? [...current, agent.id] : current.filter(id => id !== agent.id))} /><span><strong>v{agent.version} · {latestIds.has(agent.id) ? "最新发布" : "历史版本"}</strong><span>{agent.description || agent.instructions.join(" ").slice(0, 160)}</span></span></label>)}</section>)}</div><label className="draft-sub"><Checkbox as="span" checked={showHistory} onCheckedChange={checked => setShowHistory(checked)} />显示历史版本（默认每个 Agent 最新版本；取消勾选不会移除已选历史版本）</label>
        </div>
      </fieldset>
      {loading ? <p role="status">正在加载 Agent 版本与模型…</p> : null}
      {error ? <div role="alert" className="sop-compose-error"><p>{error}</p>{!busy && !models ? <Button variant="ghost" size="sm" type="button" className="btn btn-ghost btn-sm" onClick={() => setRevision((value) => value + 1)}>重新加载目录</Button> : null}</div> : null}
      {result ? <SopComposeResultPanel result={result} catalog={catalog} onOpen={() => { if (result.draft) onOpen(result.draft); }} /> : null}
      {!result?.draft ? <footer><span>生成会调用所选模型；最多校验并修正 3 次。首版支持串行 Agent 组合。</span>{busy ? <Button variant="ghost" size="sm" type="button" className="btn btn-ghost btn-sm" onClick={() => request.current?.abort()}>停止生成</Button> : null}<Button variant="primary" size="sm" type="button" className="btn btn-primary btn-sm" disabled={busy || loading || !models || !modelId || !requirement.trim() || !selected.length} onClick={() => void generate()}>{busy ? "正在规划与校验…" : "生成新草稿"}</Button></footer> : null}
    </section>
  );
}
