import { useEffect, useMemo, useState, type FormEvent } from "react";
import { EVALUATION_RUN_LIMIT, EVALUATION_SAMPLE_LIMIT, agentEvaluationVersionIssue, defaultEvaluationGatePolicy, evaluationTurnsPerGroup, missingEvaluationToolFixture, parseEvaluationDataset, parseEvaluationGatePolicy, parseEvaluationInput, type EvaluationInput, type EvaluationReport, type EvaluationTarget, type RegressionSetVersion } from "@orbit/runtime-contracts";
import { WorkflowResourceLimitError, type AgentVersion } from "@orbit/workflow-core";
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

import { EvaluationGateRequirements } from "./EvaluationGateDetails";
import { RegressionVersionPicker } from "./RegressionVersionPicker";

export type EvaluationSeed = { kind: "agent" | "workflow"; id: string } | { kind: "skill"; skillId: string };

type Option = { id: string; name: string };
type VersionOption = Option & Pick<AgentVersion, "modelId" | "outputMode"> & { issue?: string; tools?: string[] };
const sample = JSON.stringify({ name: "行动项标注", cases: [{ name: "未指定负责人", inputs: { notes: "请整理台账，负责人尚未指定。" }, assertions: [
  { kind: "equals", path: ["owner"], expected: null },
  { kind: "quote", path: ["evidence"], input: "notes" },
] }] }, null, 2);

/** Choose published versions and import a labeled JSON dataset. */
export function EvaluationForm({ onCreate, onClose, seed, source, initialVersion }: {
  seed?: EvaluationSeed; source?: EvaluationReport; initialVersion?: RegressionSetVersion;
  onCreate: (input: EvaluationInput, regressionVersionId?: string) => Promise<void>; onClose: () => void;
}) {
  const [kind, setKind] = useState<EvaluationTarget["kind"]>(source?.target.kind ?? seed?.kind ?? "agent");
  const [options, setOptions] = useState<Option[]>([]);
  const [versions, setVersions] = useState<VersionOption[]>();
  const [mode, setMode] = useState<"single" | "compare">(source && source.target.mode !== "single" ? "compare" : "single");
  const [id, setId] = useState(source?.target.id ?? (seed && seed.kind !== "skill" ? seed.id : ""));
  const [baseline, setBaseline] = useState(source && source.target.mode !== "single" ? source.target.baseline : "");
  const [candidate, setCandidate] = useState(source?.target.candidate ?? "");
  const [skillId, setSkillId] = useState(source?.target.kind === "skill" ? source.target.skillId : seed?.kind === "skill" ? seed.skillId : "");
  const [name, setName] = useState(source ? `复测 · ${source.name}`.slice(0, 80) : "");
  const [dataset, setDataset] = useState("");
  const [useRegression, setUseRegression] = useState(Boolean(initialVersion));
  const [regressionVersion, setRegressionVersion] = useState(initialVersion);
  const [samples, setSamples] = useState(source?.samplesPerCase ?? 1);
  const [acceptanceMinimum, setAcceptanceMinimum] = useState("100");
  const [comparisonMinimum, setComparisonMinimum] = useState("");
  const [maximumDrop, setMaximumDrop] = useState("0");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const single = kind === "agent" && mode === "single";
  const chosenVersion = versions?.find(version => version.id === candidate);
  const eligibleVersions = versions?.filter(version => !version.issue);
  const datasetPreview = useMemo(() => {
    if (source) return { dataset: source.dataset };
    if (useRegression) return regressionVersion ? { dataset: { name: regressionVersion.name, cases: regressionVersion.entries.map(entry => entry.item) } } : undefined;
    if (!dataset.trim()) return undefined;
    let value: unknown;
    try { value = JSON.parse(dataset); }
    catch { return { error: "请检查数据集 JSON 格式。" }; }
    try { return { dataset: parseEvaluationDataset(value) }; }
    catch (error) {
      return { error: error instanceof TypeError || error instanceof WorkflowResourceLimitError ? error.message : getErrorMessage(error) };
    }
  }, [dataset, source, useRegression, regressionVersion]);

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
    const load: Promise<VersionOption[]> = kind === "workflow"
      ? fetchWorkflowVersions(id).then(items => items.map(item => ({ id: item.id, name: `v${item.version}` })))
      : fetchAgentVersions(id).then(items => items.map(item => ({
        id: item.id, name: `v${item.version}`, modelId: item.modelId, outputMode: item.outputMode ?? "prompt", issue: agentEvaluationVersionIssue(item, true), tools: item.toolPolicy.allowedToolIds,
      })));
    void load.then(items => {
      if (!current) return;
      setVersions(items);
      const eligible = items.filter(item => !item.issue);
      if (!source && kind === "agent" && eligible.length === 1) setCandidate(eligible[0].id);
    }, error => { if (current) setError(getErrorMessage(error)); });
    return () => { current = false; };
  }, [id, kind, source]);

  const runsPerCase = samples * (single ? 1 : kind === "skill" ? 3 : 2);
  const planned = (datasetPreview?.dataset?.cases.length ?? 0) * runsPerCase;
  const plannedTurns = datasetPreview?.dataset ? evaluationTurnsPerGroup(datasetPreview.dataset) * runsPerCase : 0;
  const baselineVersion = versions?.find(version => version.id === baseline);
  const canSubmit = Boolean(id && chosenVersion && !chosenVersion.issue && (single || (baselineVersion && !baselineVersion.issue && baseline !== candidate))
    && datasetPreview?.dataset && plannedTurns <= EVALUATION_RUN_LIMIT && !busy);

  function choose(id: string) {
    setId(id); setBaseline(""); setCandidate(""); setVersions(undefined); setError("");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canSubmit || !datasetPreview?.dataset) return;
    let input: EvaluationInput;
    try {
      const target = single ? { kind, mode: "single", id, candidate } : { kind, id, baseline, candidate, skillId };
      const rules = single ? { minCandidatePassPercent: Number(acceptanceMinimum) }
        : { maxCaseDropPoints: maximumDrop.trim() ? Number(maximumDrop) : null,
          ...(comparisonMinimum.trim() ? { minCandidatePassPercent: Number(comparisonMinimum) } : {}) };
      const gatePolicy = source ? source.gatePolicy : parseEvaluationGatePolicy(rules, { mode: single ? "single" : undefined });
      input = parseEvaluationInput({ name, target, samplesPerCase: samples, dataset: datasetPreview.dataset, gatePolicy });
      const toolIds = [...new Set([...(chosenVersion?.tools ?? []), ...(!single ? baselineVersion?.tools ?? [] : [])])];
      for (const item of input.dataset.cases) {
        const missing = missingEvaluationToolFixture(toolIds, item.toolFixtures);
        if (missing) throw new TypeError(`用例「${item.name}」缺少授权工具 ${missing} 的夹具。`);
      }
    } catch (error) {
      setError(error instanceof TypeError || error instanceof WorkflowResourceLimitError ? error.message : getErrorMessage(error));
      return;
    }
    setBusy(true); setError("");
    try { await onCreate(input, useRegression ? regressionVersion?.id : undefined); }
    catch (error) { setError(getErrorMessage(error)); }
    finally { setBusy(false); }
  }

  return <form aria-labelledby="evaluation-form-title" className="evaluation-form" onSubmit={event => void submit(event)}>
    <Card size="compact">
      <CardHeader><CardTitle id="evaluation-form-title" as="h2">{source ? "发起复测" : "新建评测"}</CardTitle></CardHeader>
      <CardContent>
        {source && <p className="mb-3 text-sm text-muted-foreground">来源评测 · {source.name}</p>}
        {error && <ErrorNotice message={error} />}
        <fieldset disabled={busy}>
          <label htmlFor="evaluation-name">实验名称</label>
          <WorkspaceInput id="evaluation-name" value={name} onChange={event => setName(event.target.value)} maxLength={80} required />
          <div className="evaluation-pair">
            <div><label htmlFor="evaluation-kind">评测对象</label><WorkspaceSelect id="evaluation-kind" value={kind} disabled={busy || Boolean(source)} onValueChange={value => {
              if (value !== "agent" && value !== "skill" && value !== "workflow") return;
              choose(""); setOptions([]); setKind(value);
            }}><option value="agent">Agent</option><option value="skill">Skill</option><option value="workflow">Workflow</option></WorkspaceSelect></div>
            <div><label htmlFor="evaluation-target">{kind === "skill" ? "宿主 Agent" : kind === "workflow" ? "Workflow" : "Agent"}</label><WorkspaceSelect id="evaluation-target" value={id} disabled={!options.length || busy || Boolean(source)} onValueChange={choose}>
              {source && !options.some(item => item.id === id) && <option value={id}>{id}</option>}
              {options.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </WorkspaceSelect></div>
          </div>
          {kind === "skill" && <><label htmlFor="evaluation-skill">Skill ID</label><WorkspaceInput id="evaluation-skill" value={skillId} readOnly={Boolean(source)} onChange={event => setSkillId(event.target.value)} required />
            <p className="evaluation-hint">发布两个宿主 Agent 版本，只更换待测 Skill 的绑定版本。评测会加入去掉此绑定的对照组。</p></>}
          {kind === "agent" && <div className="grid gap-2">
            <label htmlFor="evaluation-mode">评测模式</label>
            <WorkspaceSelect id="evaluation-mode" value={mode} disabled={busy || Boolean(source)} onValueChange={value => {
              if (value === "single" || value === "compare") { setMode(value); setBaseline(""); setError(""); }
            }}><option value="single">单版验收</option><option value="compare">版本对比</option></WorkspaceSelect>
          </div>}
          <div className={single ? "grid gap-2" : "evaluation-pair"}>
            {!single && <div><label htmlFor="evaluation-baseline">基线版本</label><WorkspaceSelect id="evaluation-baseline" value={baseline} disabled={!versions?.length || busy || Boolean(source)} onValueChange={setBaseline}>
              {versions?.map(item => <option key={item.id} value={item.id} disabled={Boolean(item.issue) || candidate === item.id}>{item.issue ? `${item.name} · ${item.issue}` : item.name}</option>)}
            </WorkspaceSelect></div>}
            <div className="grid gap-2"><label htmlFor="evaluation-candidate">{single ? "验收版本" : "候选版本"}</label><WorkspaceSelect id="evaluation-candidate" value={candidate} disabled={!versions?.length || busy} onValueChange={setCandidate}>
              {versions?.map(item => <option key={item.id} value={item.id} disabled={Boolean(item.issue) || (!single && baseline === item.id)}>{item.issue ? `${item.name} · ${item.issue}` : item.name}</option>)}
            </WorkspaceSelect></div>
          </div>
          {source && versions && !single && !baselineVersion && <ErrorNotice message="来源基线版本已不可用。" />}
          {source && versions && !chosenVersion && <p className="evaluation-hint">来源候选版本已不可用，请选择其他已发布版本。</p>}
          {versions?.length === 0 && <p className="evaluation-hint">请先发布版本。</p>}
          {Boolean(versions?.length) && eligibleVersions?.length === 0 && <p className="evaluation-hint">没有可评测的版本。展开版本列表查看原因。</p>}
          {kind === "agent" && !single && eligibleVersions?.length === 1 && <p className="evaluation-hint">版本对比需要两个可评测版本。当前版本可用于单版验收。</p>}
          {(Boolean(chosenVersion?.tools?.length) || (!single && Boolean(baselineVersion?.tools?.length))) &&
            <p className="evaluation-hint">此版本授权了工具。请在每条用例的 toolFixtures 中提供对应的固定返回值。</p>}
          {single && chosenVersion?.modelId && <Card size="compact" variant="muted"><CardContent className="grid gap-1 text-xs text-muted-foreground">
            <p className="break-all">模型 <strong className="font-medium text-foreground">{chosenVersion.modelId}</strong></p>
            <p>输出模式 <strong className="font-medium text-foreground">{chosenVersion.outputMode === "native" ? "Mastra 结构化" : "提示词与结果校验"}</strong></p>
          </CardContent></Card>}
          <label htmlFor="evaluation-samples">每组每用例采样</label>
          <WorkspaceSelect id="evaluation-samples" value={samples} disabled={busy} onValueChange={value => setSamples(Number(value))}>
            {Array.from({ length: EVALUATION_SAMPLE_LIMIT }, (_, index) => <option key={index} value={index + 1}>{index + 1} 次</option>)}
          </WorkspaceSelect>
          <WorkspaceDisclosure label="质量门禁">
            {source ? <EvaluationGateRequirements policy={source.gatePolicy ?? defaultEvaluationGatePolicy(source.target)} /> : <div className="grid gap-2">
              <label htmlFor="evaluation-minimum-pass">候选最低通过率（%）</label>
              <WorkspaceInput id="evaluation-minimum-pass" inputMode="numeric" value={single ? acceptanceMinimum : comparisonMinimum}
                onChange={event => (single ? setAcceptanceMinimum : setComparisonMinimum)(event.target.value)} placeholder={single ? undefined : "留空时不设最低通过率"} />
              {!single && <>
                <label htmlFor="evaluation-maximum-drop">单条用例最大通过率降幅（百分点）</label>
                <WorkspaceInput id="evaluation-maximum-drop" inputMode="numeric" value={maximumDrop} onChange={event => setMaximumDrop(event.target.value)} />
              </>}
            </div>}
          </WorkspaceDisclosure>
          {source ? <WorkspaceDisclosure label={`数据集 · ${source.datasetName}`}>
            <pre className="evaluation-diff-source whitespace-pre-wrap break-words">{JSON.stringify(source.dataset, null, 2)}</pre>
          </WorkspaceDisclosure> : <>
            <Button size="sm" variant="outline" className="justify-self-start" disabled={busy} onClick={() => setUseRegression(value => !value)}>
              {useRegression ? "使用自定义数据集" : "从回归集选择"}
            </Button>
            {useRegression ? <RegressionVersionPicker selected={regressionVersion} onSelect={setRegressionVersion} disabled={busy} /> : <>
              <div className="evaluation-field-heading"><strong className="text-sm font-medium">数据集</strong>
                <Button type="button" variant="ghost" size="sm" disabled={busy || Boolean(dataset)} onClick={() => setDataset(sample)}>填入示例</Button>
              </div>
              <WorkspaceJsonUpload label="导入数据集" maxSize={96 * 1024} sizeLabel="JSON · 最大 96 KB" compact disabled={busy} onFile={file => {
                void file.text().then(setDataset, error => setError(getErrorMessage(error)));
              }} onTooLarge={() => setError("数据集文件超出 96 KB。")} />
              <WorkspaceDisclosure label="粘贴或编辑 JSON" openOnChange={Boolean(dataset)}>
                <textarea aria-label="数据集 JSON" className="input agent-code-input" value={dataset} onChange={event => setDataset(event.target.value)} maxLength={98_304} rows={8} spellCheck={false} />
              </WorkspaceDisclosure>
            </>}
          </>}
          {datasetPreview?.error && <ErrorNotice message={datasetPreview.error} />}
          {datasetPreview?.dataset && <p className="evaluation-hint text-sm">{datasetPreview.dataset.cases.length} 条用例 · 计划运行 {planned} 次{plannedTurns > planned && ` · 共 ${plannedTurns} 轮模型对话`}</p>}
          {plannedTurns > EVALUATION_RUN_LIMIT && <ErrorNotice message={`每批评测最多 ${EVALUATION_RUN_LIMIT} 轮模型对话。`} />}
        </fieldset>
      </CardContent>
      <CardFooter className="justify-end"><Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onClose}>取消</Button>
        <Button type="submit" size="sm" disabled={!canSubmit}>{busy ? "正在创建…" : "运行评测"}</Button></CardFooter>
    </Card>
  </form>;
}
