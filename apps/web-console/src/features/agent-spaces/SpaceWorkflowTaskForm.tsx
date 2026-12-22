import { useEffect, useMemo, useRef, useState } from "react";
import { SPACE_WORKFLOW_FILES_INPUT, type AgentSpaceFile, type BrowserIdentitySession, type SpaceWorkflowBinding, type SpaceWorkflowRunSelection } from "@orbit/runtime-contracts";
import { assertWorkflowInputBudget, type WorkflowVersion } from "@orbit/workflow-core";
import { fetchWorkflowVersion } from "../../api/workflows";
import { Button } from "../../components/beui/components/motion/button/base";
import { WorkspaceSelect } from "../../components/controls/WorkspaceSelect";
import { getErrorMessage, UserInputError } from "../../lib/errors/error-factory";
import { useTenantTask } from "../tenant-skills/use-tenant-task";
import { collectWorkflowInputs, WorkflowInputControl, workflowInputFields } from "../workflow/runs/components/WorkflowInputControl";
import { prefillWorkflowInputs } from "./space-workflow-prefill";

const fileLabels = ["第一份 CSV", "第二份 CSV（可选）"];
const textFieldClass = "min-w-0 rounded-md border border-border bg-background p-2";

/** 使用空间已绑定的固定版本生成业务表单，并沿用空间的文件引用和运行入口。 */
export function SpaceWorkflowTaskForm({ binding, files, session, busy, onSessionInvalid, onStart, previous }: {
  binding: SpaceWorkflowBinding; files: AgentSpaceFile[]; session: BrowserIdentitySession; busy: boolean;
  onSessionInvalid: () => void; onStart: (selection: SpaceWorkflowRunSelection) => void;
  previous?: SpaceWorkflowRunSelection;
}) {
  const { run, error, busy: loading } = useTenantTask(onSessionInvalid);
  const [definition, setDefinition] = useState<WorkflowVersion>();
  const [values, setValues] = useState<Record<string, string>>({});
  const [fileSlots, setFileSlots] = useState(["", ""]);
  const [outputOverride, setOutputOverride] = useState<string>();
  const [advanced, setAdvanced] = useState(false);
  const [raw, setRaw] = useState("{}");
  const [inputError, setInputError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const load = () => void run(async signal => {
    const version = await fetchWorkflowVersion(binding.workflowId, binding.versionId, session, signal);
    if (!signal.aborted) setDefinition(version);
  }, true);
  useEffect(load, [binding.workflowId, binding.versionId]);
  const fields = useMemo(() => definition ? workflowInputFields(definition.nodes) : [], [definition]);
  const fileField = fields.find(field => field.id === SPACE_WORKFLOW_FILES_INPUT && field.dataType === "array");
  const savesCsv = definition?.nodes.some(node => node.kind === "builtin" && node.type === "end" && node.config.outputs.some(output => output.id === "csv"));
  useEffect(() => {
    if (!definition || !previous) return;
    const { values, raw, advanced } = prefillWorkflowInputs(fields.filter(field => field !== fileField), previous.inputs ?? {});
    setValues(values);
    setRaw(raw);
    setAdvanced(advanced || Boolean(previous.fileIds?.length && !fileField) || Boolean(previous.outputName && !savesCsv));
    setFileSlots(fileLabels.map((_, index) => previous.fileIds?.[index] ?? ""));
    setOutputOverride(previous.outputName ?? "");
    setInputError("");
    form.current?.focus();
  }, [definition, fields, fileField, previous, savesCsv]);

  if (!definition) return error ? <div className="space-y-1">
    <p role="alert" className="text-xs text-destructive">{error}</p>
    <Button size="sm" variant="ghost" disabled={loading || busy} onClick={load}>重试读取任务</Button>
  </div> : <p role="status" className="text-xs text-muted-foreground">正在读取任务参数…</p>;

  const typedFields = fields.filter(field => field !== fileField);
  const outputName = outputOverride ?? (savesCsv ? "report.csv" : "");
  const showFiles = Boolean(fileField) || advanced;
  const filesRequired = !advanced && fileField?.required && fileField.defaultValue === undefined;

  return <form ref={form} tabIndex={-1} aria-label="Workflow 运行参数" className="grid min-w-0 gap-2 text-sm" noValidate onSubmit={event => {
    event.preventDefault();
    if (busy) return;
    setInputError("");
    try {
      let inputs: Record<string, unknown>;
      if (advanced) {
        try { inputs = JSON.parse(raw); }
        catch { throw new UserInputError("运行输入需要是有效的 JSON 对象。"); }
      } else inputs = collectWorkflowInputs(typedFields, values);
      assertWorkflowInputBudget(inputs);
      const fileIds = showFiles ? fileSlots.filter(Boolean) : [];
      if (fileIds.some(id => !files.some(file => file.id === id))) {
        throw new UserInputError("所选文件已不可用，请重新选择 CSV。");
      }
      if (showFiles && (fileSlots[1] || filesRequired) && !fileSlots[0]) {
        throw new UserInputError("请选择第一份 CSV。");
      }
      if (fileIds.length && Object.hasOwn(inputs, SPACE_WORKFLOW_FILES_INPUT)) {
        throw new UserInputError("已选择空间文件，请从 JSON 输入移除 spaceFiles 字段。");
      }
      const output = savesCsv || advanced ? outputName.trim() : "";
      if (output && (!/\.csv$/i.test(output) || /[/\\\u0000-\u001f\u007f]/.test(output))) {
        throw new UserInputError("产物文件名须以 .csv 结尾，且不能包含路径或控制字符。");
      }
      onStart({ versionId: binding.versionId, inputs, ...(fileIds.length ? { fileIds } : {}), ...(output ? { outputName: output } : {}) });
    } catch (reason) { setInputError(getErrorMessage(reason, { source: "input" })); }
  }}>
    {advanced ? <label className="grid gap-1 text-xs">运行输入 JSON
      <textarea aria-label="空间 Workflow 输入 JSON" className={textFieldClass} rows={2} value={raw} disabled={busy} onChange={event => setRaw(event.target.value)} />
    </label> : typedFields.map(field => <WorkflowInputControl key={field.id} field={field} compact disabled={busy}
      value={Object.hasOwn(values, field.id) ? values[field.id] : ""} onChange={value => setValues(current => ({ ...current, [field.id]: value }))} />)}
    {showFiles ? <fieldset className="grid min-w-0 gap-1 text-xs" disabled={busy}>
      <legend>{fileField?.name ?? "空间文件"}</legend>
      {fileField?.description ? <p className="text-muted-foreground">{fileField.description}</p> : null}
      {files.length || fileSlots.some(Boolean) ? fileSlots.map((selected, index) => <WorkspaceSelect key={fileLabels[index]}
        aria-label={fileLabels[index]} value={selected} disabled={busy}
        onValueChange={value => setFileSlots(current => current.map((id, slot) => slot === index ? value : id))}>
        <option value="">{fileLabels[index]}</option>
        {selected && !files.some(file => file.id === selected) ? <option value={selected} disabled>文件已不可用</option> : null}
        {files.map(file => <option key={file.id} value={file.id} disabled={file.id === fileSlots[1 - index]}>
          {files.some(other => other.name === file.name && other.id !== file.id) ? `${file.name} · ${file.id.slice(0, 8)}` : file.name}
        </option>)}
      </WorkspaceSelect>) : <p className="text-muted-foreground">空间暂无可选 CSV。</p>}
    </fieldset> : null}
    {savesCsv || advanced ? <label className="grid gap-1 text-xs">CSV 产物文件名（可选）
      <input className={textFieldClass} value={outputName} disabled={busy} maxLength={120} onChange={event => setOutputOverride(event.target.value)} />
    </label> : null}
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      <input type="checkbox" checked={advanced} disabled={busy} onChange={event => { setAdvanced(event.target.checked); setInputError(""); }} />高级 JSON 输入
    </label>
    {inputError ? <p role="alert" className="text-xs text-destructive">{inputError}</p> : null}
    <Button size="sm" variant="primary" type="submit" disabled={busy}>运行 Workflow</Button>
  </form>;
}
