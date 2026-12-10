import { WorkspaceDisclosure } from "../../../components/controls/WorkspaceDisclosure";
import { WorkspaceJsonUpload } from "../../../components/controls/WorkspaceJsonUpload";
import { Button } from "../../../components/beui/components/motion/button/base";
import { useRef, useState } from "react";
import type { SkillPackageInput } from "../../../api/index";
import { getErrorMessage, UserInputError } from "../../../lib/errors/error-factory";

/** 私有发布支持 JSON 技能包文件；失败时保留原文，成功后才关闭。 */
export function SkillPublishForm({ onPublish, onClose }: {
  onPublish: (input: SkillPackageInput) => Promise<void>;
  onClose: () => void;
}) {
  const locked = useRef(false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function publish() {
    if (locked.current) return;
    let input: SkillPackageInput;
    try {
      const parsed = JSON.parse(text);
      if (!parsed || !Array.isArray(parsed.files) || !parsed.files.length || parsed.files.some((file: { path?: unknown; content?: unknown }) => !file || typeof file.path !== "string" || typeof file.content !== "string")) throw new UserInputError("技能包需要非空 files 数组，每项包含 path 和 content 文本。");
      input = parsed;
    } catch (cause) { setError(cause instanceof SyntaxError ? "JSON 语法不正确，请检查引号、逗号和括号。" : getErrorMessage(cause));return; }
    locked.current = true;setBusy(true);setError("");
    try { await onPublish(input);setText("");onClose(); }
    catch (cause) { setError(getErrorMessage(cause)); }
    finally { locked.current = false;setBusy(false); }
  }
  return <section className="hub-upload-panel" aria-label="发布私有技能" aria-busy={busy}>
    <h2>发布私有技能</h2>
    <p className="draft-sub">将技能包发布到私有仓库，发布成功后仍需点击「安装」。支持包含 files 的 JSON 技能包文件；暂不支持 ZIP。</p>
    <WorkspaceJsonUpload
      label="选择技能包 JSON"
      sizeLabel="最多 5 MB"
      maxSize={5 * 1024 * 1024}
      disabled={busy}
      onTooLarge={() => setError("文件不能超过 5 MB。")}
      onFile={async file => {
        try { setText(await file.text()); setError(""); }
        catch (cause) { setError(getErrorMessage(cause)); }
      }}
    />
    <WorkspaceDisclosure label={<>查看或粘贴技能包 JSON</>} openOnChange={Boolean(text)}><label htmlFor="skill-package-json" className="sr-only">技能包 JSON</label><textarea id="skill-package-json" className="input" rows={5} spellCheck={false} disabled={busy} placeholder={'{"files":[{"path":"SKILL.md","content":"..."}]}'} value={text} onChange={event => setText(event.target.value)} /></WorkspaceDisclosure>
    {error ? <p role="alert" className="agent-field-error">{error}</p> : null}
    <div className="ag-actions"><Button variant="primary" size="sm" type="button" className="btn btn-primary" disabled={busy || !text.trim()} onClick={() => void publish()}>{busy ? "发布中…" : "发布到私有仓库"}</Button><Button variant="ghost" size="sm" type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>关闭（保留输入）</Button></div>
  </section>;
}
