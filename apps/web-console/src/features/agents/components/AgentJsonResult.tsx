import { WorkspaceDisclosure } from "../../../components/controls/WorkspaceDisclosure";
import { CopyButton } from "../../../components/beui/components/motion/copy-button";
import { useState, type ReactNode } from "react";

function JsonValue({ value, depth = 0 }: { value: unknown; depth?: number }) {
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value);
    return <WorkspaceDisclosure label={<>{Array.isArray(value) ? `数组 · ${entries.length} 项` : `对象 · ${entries.length} 个字段`}</>} className="json-branch" defaultOpen={depth < 3}>
      <dl>{entries.map(([key, item]) => <div className="json-entry" key={key}><dt>{key}</dt><dd><JsonValue value={item} depth={depth + 1} /></dd></div>)}</dl>
    </WorkspaceDisclosure>;
  }
  return typeof value === "string"
    ? <pre className="json-string">{value || '""'}</pre>
    : <code className="json-scalar">{value === null ? "null" : String(value)}</code>;
}

/** 安全展示模型结果，文本正常换行，复杂结构可折叠，并保留原始 JSON。 */
export function AgentJsonResult({ value, className = "", textPreview }: {
  value: unknown;
  className?: string;
  textPreview?: { text: string; render: (text: string) => ReactNode };
}) {
  const [notice, setNotice] = useState("");
  let parsed = value;
  if (typeof value === "string" && /^[\s]*[\[{]/.test(value)) {
    // 仅尝试展开完整 JSON 容器；模型的普通文本始终原样展示。
    try { parsed = JSON.parse(value); } catch { /* 非 JSON 文本保留原文。 */ }
  }
  const raw = JSON.stringify(value, null, 2) ?? String(value);
  const text = textPreview?.text ?? (parsed && typeof parsed === "object" && !Array.isArray(parsed) && Object.keys(parsed).length === 1 && "text" in parsed && typeof parsed.text === "string" ? parsed.text : typeof parsed === "string" ? parsed : null);
  return <section className={`agent-json-result ${className}`} aria-label="结构化测试结果">
    <div className="json-result-heading"><strong>输出结果</strong><CopyButton showLabel value={text ?? raw} labels={{ copy: text !== null ? "复制文本" : "复制 JSON", copied: "已复制" }} onCopy={() => setNotice("")} onCopyError={() => setNotice("复制失败，请展开原始 JSON 手动复制。")} /></div>
    {textPreview ? textPreview.render(textPreview.text) : text !== null ? <div className="agent-text-result">{text}</div> : <JsonValue value={parsed} />}
    {notice ? <p role="status" className="draft-sub">{notice}</p> : null}
    <WorkspaceDisclosure label={<>原始 JSON</>}><pre>{raw}</pre></WorkspaceDisclosure>
  </section>;
}
