import { useEffect, useState, type FormEvent } from "react";
import { parseEvaluationInput, type EvaluationInput, type EvaluationTarget } from "@orbit/runtime-contracts";
import { fetchAgentVersions } from "../../api/agents";
import { fetchWorkflowDrafts, fetchWorkflowVersions } from "../../api/workflows";
import { getErrorMessage } from "../../lib/errors/error-factory";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "../../components/beui/components/motion/card";
import { WorkspaceDisclosure } from "../../components/controls/WorkspaceDisclosure";
import { WorkspaceJsonUpload } from "../../components/controls/WorkspaceJsonUpload";
import { Button } from "../../components/beui/components/motion/button/base";
import { WorkspaceInput } from "../../components/controls/WorkspaceInput";
import { WorkspaceSelect } from "../../components/controls/WorkspaceSelect";
import { ErrorNotice } from "../../components/feedback/ErrorNotice";

export type EvaluationSeed = { kind: "agent" | "workflow"; id: string } | { kind: "skill"; skillId: string };

type Option = { id: string; name: string };
const sample = JSON.stringify({ name: "行动项标注", cases: [{ name: "未指定负责人", inputs: { notes: "请整理台账，负责人尚未指定。" }, assertions: [
  { kind: "equals", path: ["owner"], expected: null },
  { kind: "quote", path: ["evidence"], input: "notes" },
] }] }, null, 2);

/** Choose published versions and import a labeled JSON dataset. */
export function EvaluationForm({ onCreate, onClose, seed }: { seed?: EvaluationSeed; onCreate: (input: EvaluationInput) => Promise<void>; onClose: () => void }) {
  const [kind, setKind] = useState<EvaluationTarget["kind"]>(seed?.kind ?? "agent");
  const [options, setOptions] = useState<Option[]>([]);
  const [versions, setVersions] = useState<Option[]>([]);
  const [id, setId] = useState(seed && seed.kind !== "skill" ? seed.id : "");
  const [baseline, setBaseline] = useState("");
  const [candidate, setCandidate] = useState("");
  const [skillId, setSkillId] = useState(seed?.kind === "skill" ? seed.skillId : "");
  const [name, setName] = useState("");
  const [dataset, setDataset] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    const load = kind === "workflow" ? fetchWorkflowDrafts().then(items => items.map(({ id, name }) => ({ id, name })))
      : fetchAgentVersions().then(items => Array.from(new Map(items.map(item => [item.agentProfileId, { id: item.agentProfileId, name: item.name }])).values()));
    void load.then(items => { if (current) setOptions(items); }, error => { if (current) setError(getErrorMessage(error)); });
    return () => { current = false; };
  }, [kind]);

  useEffect(() => {
    if (!id) return;
    let current = true;
    const load = kind === "workflow" ? fetchWorkflowVersions(id) : fetchAgentVersions(id);
    void load.then(items => { if (current) setVersions(items.map(item => ({ id: item.id, name: `v${item.version}` }))); },
      error => { if (current) setError(getErrorMessage(error)); });
    return () => { current = false; };
  }, [id, kind]);

  function choose(id: string) {
    setId(id); setBaseline(""); setCandidate(""); setVersions([]); setError("");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      let parsed;
      try { parsed = JSON.parse(dataset); }
      catch { throw new Error("请检查数据集 JSON 格式。"); }
      await onCreate(parseEvaluationInput({ name, target: { kind, id, baseline, candidate, skillId }, dataset: parsed }));
    } catch (error) { setError(getErrorMessage(error)); }
    finally { setBusy(false); }
  }

  return <form className="evaluation-form" onSubmit={event => void submit(event)}>
    <Card size="compact">
      <CardHeader><CardTitle as="h2">新建版本对比</CardTitle></CardHeader>
      <CardContent>
        {error && <ErrorNotice message={error} />}
        <fieldset disabled={busy}>
          <label htmlFor="evaluation-name">实验名称</label>
          <WorkspaceInput id="evaluation-name" value={name} onChange={event => setName(event.target.value)} maxLength={80} required />
          <div className="evaluation-pair">
            <div><label htmlFor="evaluation-kind">评测对象</label><WorkspaceSelect id="evaluation-kind" value={kind} disabled={busy} onValueChange={value => {
              if (value !== "agent" && value !== "skill" && value !== "workflow") return;
              choose(""); setOptions([]); setKind(value);
            }}><option value="agent">Agent</option><option value="skill">Skill</option><option value="workflow">Workflow</option></WorkspaceSelect></div>
            <div><label htmlFor="evaluation-target">{kind === "workflow" ? "Workflow" : "宿主 Agent"}</label><WorkspaceSelect id="evaluation-target" value={id} disabled={!options.length || busy} onValueChange={choose}>
              {options.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </WorkspaceSelect></div>
          </div>
          {kind === "skill" && <><label htmlFor="evaluation-skill">Skill ID</label><WorkspaceInput id="evaluation-skill" value={skillId} onChange={event => setSkillId(event.target.value)} required />
            <p className="evaluation-hint">发布两个宿主 Agent 版本，只更换待测 Skill 的绑定版本。评测会加入去掉此绑定的对照组。</p></>}
          <div className="evaluation-pair">
            <div><label htmlFor="evaluation-baseline">基线版本</label><WorkspaceSelect id="evaluation-baseline" value={baseline} disabled={!versions.length || busy} onValueChange={setBaseline}>
              {versions.map(item => <option key={item.id} value={item.id} disabled={candidate === item.id}>{item.name}</option>)}
            </WorkspaceSelect></div>
            <div><label htmlFor="evaluation-candidate">候选版本</label><WorkspaceSelect id="evaluation-candidate" value={candidate} disabled={!versions.length || busy} onValueChange={setCandidate}>
              {versions.map(item => <option key={item.id} value={item.id} disabled={baseline === item.id}>{item.name}</option>)}
            </WorkspaceSelect></div>
          </div>
          <div className="evaluation-field-heading"><strong className="text-sm font-medium">数据集</strong>
            <Button type="button" variant="ghost" size="sm" disabled={busy || Boolean(dataset)} onClick={() => setDataset(sample)}>填入示例</Button>
          </div>
          <WorkspaceJsonUpload label="导入数据集" maxSize={96 * 1024} sizeLabel="JSON · 最大 96 KB" compact disabled={busy} onFile={file => {
            void file.text().then(setDataset, error => setError(getErrorMessage(error)));
          }} onTooLarge={() => setError("数据集文件超出 96 KB。")} />
          <WorkspaceDisclosure label="粘贴或编辑 JSON" openOnChange={Boolean(dataset)}>
            <textarea aria-label="数据集 JSON" className="input agent-code-input" value={dataset} onChange={event => setDataset(event.target.value)} maxLength={98_304} rows={8} spellCheck={false} />
          </WorkspaceDisclosure>
        </fieldset>
      </CardContent>
      <CardFooter className="justify-end"><Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onClose}>取消</Button>
        <Button type="submit" size="sm" disabled={busy || !id || !baseline || !candidate || !dataset.trim()}>{busy ? "正在创建…" : "运行评测"}</Button></CardFooter>
    </Card>
  </form>;
}
