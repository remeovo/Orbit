import { useReducedMotionConfig } from "motion/react";
import type { BuilderFieldSource } from "@orbit/runtime-contracts";

/** 只展示已保存的作者与可核对原文，不将模型引用包装为人工确认。 */
export function AgentBuilderFieldSource({ source, unsaved = false, hasValue = true, onViewRequirement }: { source?: BuilderFieldSource; unsaved?: boolean; hasValue?: boolean; onViewRequirement?: (messageId: string) => void }) {
  const reduceMotion = useReducedMotionConfig();
  if (unsaved) return <small className="ab-field-source">人工修改 · 未保存</small>;
  if (!source) return hasValue ? <small className="ab-field-source">来源未记录</small> : null;
  if (source.kind !== "ai") return <small className="ab-field-source">{source.kind === "manual" ? "人工修改" : "已有卡片"} · r{source.revision}</small>;
  return <details className="ab-field-source"><summary>{source.requirement ? "引用用户要求 · AI 整理" : "AI 建议"} · r{source.revision}</summary>
    {source.requirement ? <><blockquote>{source.requirement.quote}</blockquote><p>已核对本轮用户原文；引用不代表用户确认 AI 改写后的字段。</p><a href={`#ab-message-${source.requirement.messageId}`} onClick={event => { event.preventDefault(); if (onViewRequirement) { onViewRequirement(source.requirement!.messageId); return; } document.getElementById(`ab-message-${source.requirement!.messageId}`)?.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" }); }}>查看原始要求</a></> : <p>该字段由 AI 补充或整理，尚无直接引用的用户要求，请检查是否符合预期。</p>}
    <small>回合 {source.turnId}{source.callId ? ` · 调用 ${source.callId}` : ""}</small>
  </details>;
}
