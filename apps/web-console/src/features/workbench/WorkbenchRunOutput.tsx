import { MarkdownContent } from "../../components/content/MarkdownContent";
import { AgentJsonResult } from "../agents/components/AgentJsonResult";

/** 识别只有一个文本字段的试跑输出，完整 JSON 仍通过结果组件查看。 */
export function WorkbenchRunOutput({ output }: { output: Record<string, unknown> }) {
  const payload = Object.keys(output).length === 1 && "result" in output ? output.result : output;
  const text = payload && typeof payload === "object" && !Array.isArray(payload)
    && Object.keys(payload).length === 1 && "text" in payload && typeof payload.text === "string" ? payload.text : undefined;
  return <AgentJsonResult value={output} className="workbench-run-output"
    textPreview={text?.trim() ? { text, render: content => <MarkdownContent content={content} allowImages={false} /> } : undefined} />;
}
