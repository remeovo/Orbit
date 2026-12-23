import { FileUp } from "lucide-react";
import { Alert, AlertContent, AlertIcon } from "../../../components/beui/components/motion/alert";
import { WorkspaceInput } from "../../../components/controls/WorkspaceInput";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../../../components/beui/components/motion/button/base";
import { WorkspaceDisclosure } from "../../../components/controls/WorkspaceDisclosure";
import { getErrorMessage, UserInputError } from "../../../lib/errors/error-factory";
import { organizationSkillPackageLimits as limits, type OrganizationSkillVersion } from "@orbit/runtime-contracts";
import type { SkillPackageInput } from "../../../api/types";
import type { readSkillZip } from "../skill-zip";

/** 新建个人或组织技能、预览可移植包，或编辑组织版本与草稿。 */
export function SkillPackageEditor({ mode, submitLabel, submitDisabled = false, organization = false, source, onSave, onClose }: {
  mode: "create" | "import" | "derive" | "edit"; submitLabel: string; submitDisabled?: boolean; organization?: boolean;
  source?: { version: OrganizationSkillVersion; files: SkillPackageInput["files"] }; onSave: (input: SkillPackageInput, signal: AbortSignal) => Promise<void>; onClose: () => void;
}) {
  const [id, setId] = useState(source?.version.skillId ?? "");
  const [name, setName] = useState(source?.version.name ?? "");
  const [version, setVersion] = useState(source ? (mode === "edit" ? source.version.version : "") : "1.0.0");
  const [draftFiles, setDraftFiles] = useState(source?.files ?? []);
  const [description, setDescription] = useState("");
  const [body, setBody] = useState("");
  const [reference, setReference] = useState("");
  const [zipName, setZipName] = useState("");
  const zipNameId = useId();
  const zipInput = useRef<HTMLInputElement>(null);
  const [imported, setImported] = useState<Awaited<ReturnType<typeof readSkillZip>>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const submission = useRef<AbortController>();
  useEffect(() => () => { generation.current++; submission.current?.abort(); }, []);
  const title = { create: "新建 Skill", derive: "派生新版本", edit: "编辑组织草稿", import: "导入技能 ZIP" }[mode];
  const hasMetadata = imported?.files.some(file => file.path === "skill.json");
  const TextInput = organization ? WorkspaceInput : "input";
  const fieldClass = organization ? "grid gap-1.5 text-sm font-medium" : "grid gap-1";
  const textareaClass = organization ? "w-full resize-y rounded-xl border border-border-strong bg-background px-3 py-2 text-sm font-normal leading-relaxed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground disabled:opacity-50" : "input w-full";
  async function preview(file: File) {
    const request = ++generation.current;
    setZipName(file.name);
    setBusy(true); setError(""); setImported(undefined);
    try {
      const pack = await (await import("../skill-zip")).readSkillZip(file);
      const metadata = pack.files.find(item => item.path === "skill.json");
      let display = pack.id, release = "1.0.0";
      if (metadata) {
        const candidate: unknown = JSON.parse(metadata.content);
        if (!candidate || typeof candidate !== "object" || !("id" in candidate) || candidate.id !== pack.id
          || !("name" in candidate) || typeof candidate.name !== "string" || !("version" in candidate) || typeof candidate.version !== "string") {
          throw new UserInputError("skill.json 需要与 SKILL.md 匹配的 ID、显示名称和版本。");
        }
        display = candidate.name; release = candidate.version;
      }
      if (request === generation.current) { setId(pack.id); setName(display); setVersion(release); setImported(pack); }
    } catch (cause) {
      if (request === generation.current) setError(cause instanceof SyntaxError ? "skill.json 不是有效的 JSON。" : getErrorMessage(cause));
    } finally { if (request === generation.current) setBusy(false); }
  }
  async function save() {
    if (busy || submitDisabled || mode === "import" && !imported) return;
    setError("");
    const request = ++generation.current;
    const controller = new AbortController();
    submission.current = controller;
    setBusy(true);
    try {
      const { readSkillHeader, validateSkillZipText } = await import("../skill-zip");
      const files = source ? [...draftFiles] : imported ? [...imported.files] : [{ path: "SKILL.md", content: `---\nname: ${id.trim()}\ndescription: ${JSON.stringify(description.trim())}\n---\n\n${body.trim()}\n` }];
      if (source) {
        if (mode === "derive" && version.trim() === source.version.version) throw new UserInputError("请输入与来源不同的版本号。");
        const metadata = files.findIndex(file => file.path === "skill.json");
        if (mode === "derive" || name.trim() !== source.version.name) {
          files[metadata] = { path: "skill.json", content: JSON.stringify({ ...JSON.parse(files[metadata].content), id, name: name.trim(), version: version.trim() }) };
        }
      } else {
        if (!hasMetadata) files.push({ path: "skill.json", content: JSON.stringify({ id: id.trim(), name: name.trim(), version: version.trim() }) });
        if (!imported && reference.trim()) files.push({ path: "references/notes.txt", content: reference.trim() });
      }
      const definition = files.find(file => file.path === "SKILL.md");
      if (!definition) throw new UserInputError("技能包缺少 SKILL.md。");
      if (!source || source.files.find(file => file.path === "SKILL.md")?.content !== definition.content) {
        if (readSkillHeader(definition.content).id !== id.trim()) throw new UserInputError("SKILL.md 的 name 必须与技能 ID 一致。");
      }
      validateSkillZipText(files);
      if (organization) {
        const encoder = new TextEncoder();
        let bytes = 0;
        for (const file of files) {
          const size = encoder.encode(file.content).length;
          if (size > limits.fileBytes) throw new UserInputError(`${file.path} 超过组织单文件限制 8 KiB。`);
          bytes += encoder.encode(file.path).length + size;
        }
        if (bytes > limits.textBytes || encoder.encode(JSON.stringify({ files })).length > limits.jsonBytes) {
          throw new UserInputError("组织技能包最多包含 16 KiB 文本，JSON 体积上限为 64 KiB。");
        }
      }
      if (controller.signal.aborted) return;
      await onSave({ files }, controller.signal);
      if (request === generation.current) onClose();
    } catch (cause) { if (request === generation.current) setError(getErrorMessage(cause)); }
    finally { submission.current = undefined; if (request === generation.current) setBusy(false); }
  }
  return <form className="skill-package-editor grid min-w-0 grid-cols-1 gap-3" aria-label={title} aria-busy={busy}
    onSubmit={event => { event.preventDefault(); void save(); }}>
    <h2 className={organization ? "text-lg font-semibold" : undefined}>{title}</h2>
    {mode === "derive" && source ? <p className={organization ? "text-sm text-muted-foreground" : undefined}>来源 {source.version.name} · {source.version.version}。保存后生成待发布的新版本。</p> : null}
    {mode === "import" ? <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button variant="outline" size="sm" aria-describedby={zipNameId} disabled={Boolean(submission.current)} onClick={() => zipInput.current?.click()}>
        <FileUp aria-hidden className="size-4" />选择技能 ZIP
      </Button>
      <input ref={zipInput} className="sr-only" type="file" tabIndex={-1} aria-label="选择技能 ZIP" accept=".zip,application/zip" disabled={Boolean(submission.current)} onChange={event => {
        const file = event.currentTarget.files?.[0];
        // 解析状态独立于文件输入，清空输入后仍可重新选择同一个 ZIP。
        event.currentTarget.value = "";
        if (file) void preview(file);
      }} />
      <span id={zipNameId} className="max-w-full min-w-0 break-all text-sm" aria-live="polite">{zipName || "未选择文件"}</span>
    </div> : null}
    {mode !== "import" || imported ? <>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <label className={fieldClass}>技能 ID<TextInput className={organization ? undefined : "input"} required maxLength={64} pattern="[a-z0-9]+(?:-[a-z0-9]+)*" value={id}
          readOnly={Boolean(imported || source)} disabled={busy} onChange={event => setId(event.target.value)} placeholder="shipment-guide" /></label>
        <label className={fieldClass}>显示名称<TextInput className={organization ? undefined : "input"} required maxLength={80} value={name} readOnly={hasMetadata} disabled={busy} onChange={event => setName(event.target.value)} /></label>
        <label className={fieldClass}>版本<TextInput className={organization ? undefined : "input"} required maxLength={40} value={version} readOnly={hasMetadata || mode === "edit"} disabled={busy} onChange={event => setVersion(event.target.value)} /></label>
      </div>
      {source ? <div className="grid gap-2">{draftFiles.map((file, index) => file.path === "skill.json" || file.path === "permissions.json" ? null :
        <WorkspaceDisclosure key={file.path} label={file.path} defaultOpen={file.path === "SKILL.md"}>
          <textarea className={textareaClass} aria-label={`编辑 ${file.path}`} rows={6} value={file.content} disabled={busy}
            onChange={event => { const content = event.target.value; setDraftFiles(current => current.map((entry, position) => position === index ? { ...entry, content } : entry)); }} />
        </WorkspaceDisclosure>)}</div> : imported ? <><p>{imported.description}</p><ul aria-label="技能包文件" className="grid gap-1">{imported.files.map(file =>
        <li key={file.path}><WorkspaceDisclosure label={file.path}><pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words">{file.content}</pre></WorkspaceDisclosure></li>)}</ul></>
        : <><label className={fieldClass}>何时使用<TextInput className={organization ? undefined : "input"} required maxLength={1024} value={description} disabled={busy} onChange={event => setDescription(event.target.value)} /></label>
          <label className={fieldClass}>Skill 说明<textarea className={textareaClass} required rows={6} value={body} disabled={busy} onChange={event => setBody(event.target.value)} /></label>
          <label className={fieldClass}>参考文本（可选）<textarea className={textareaClass} rows={3} value={reference} disabled={busy} onChange={event => setReference(event.target.value)} /></label></>}
    </> : null}
    {error ? <Alert variant="destructive"><AlertIcon /><AlertContent>{error}</AlertContent></Alert> : null}
    <div className="ag-actions flex flex-wrap gap-2"><Button type="submit" variant="primary" size="sm" disabled={busy || submitDisabled || (mode === "import" && !imported)}>{submitLabel}</Button>
      <Button type="button" variant="ghost" size="sm" disabled={Boolean(submission.current)} onClick={onClose}>关闭</Button></div>
  </form>;
}
