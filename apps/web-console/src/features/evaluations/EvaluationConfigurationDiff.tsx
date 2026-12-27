import { useEffect, useState } from "react";
import type { EvaluationArm, EvaluationTarget } from "@orbit/runtime-contracts";
import { fetchAgentVersionSnapshot } from "../../api/agents";
import { fetchWorkflowVersion } from "../../api/workflows";
import { ErrorNotice } from "../../components/feedback/ErrorNotice";
import { getErrorMessage } from "../../lib/errors/error-factory";
import { EvaluationTextDiff } from "./EvaluationTextDiff";
import { formatEvaluationJson } from "./evaluation-diff";

async function readConfiguration(kind: EvaluationTarget["kind"], id: string, versionId: string, contentHash: string, signal: AbortSignal) {
  if (kind === "workflow") {
    const version = await fetchWorkflowVersion(id, versionId, undefined, signal);
    if (version.workflowId !== id || version.id !== versionId || version.contentHash !== contentHash) {
      throw new Error("Workflow 发布版本与评测记录不匹配。");
    }
    const { sourceRevision: _sourceRevision, ...metadata } = version.metadata ?? {};
    const nodes = [...version.nodes].sort((a, b) => a.id.localeCompare(b.id));
    const edges = [...version.edges].sort((a, b) => a.id.localeCompare(b.id));
    return { settings: formatEvaluationJson({ schemaVersion: version.schemaVersion, metadata, nodes, edges }), instructions: [] };
  }
  const version = await fetchAgentVersionSnapshot(versionId, signal);
  if (version.agentProfileId !== id || version.id !== versionId || version.contentHash !== contentHash) {
    throw new Error("Agent 发布版本与评测记录不匹配。");
  }
  const { name, description, instructions, modelId, toolPolicy, skillPolicy, outputMode = "prompt", outputSchema } = version;
  return { settings: formatEvaluationJson({ name, description, modelId, toolPolicy, skillPolicy, outputMode, outputSchema }), instructions };
}

type Configuration = Awaited<ReturnType<typeof readConfiguration>>;
type Version = Pick<EvaluationArm, "version" | "versionId" | "contentHash">;

/** 按已保存的版本 ID 和哈希读取发布快照，与当前草稿隔离。 */
export function EvaluationConfigurationDiff({ kind, id, baseline, candidate }: {
  kind: EvaluationTarget["kind"]; id: string; baseline: Version; candidate: Version;
}) {
  const { versionId: beforeId, contentHash: beforeHash } = baseline;
  const { versionId: afterId, contentHash: afterHash } = candidate;
  const [data, setData] = useState<{ before: Configuration; after: Configuration }>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      readConfiguration(kind, id, beforeId, beforeHash, controller.signal),
      readConfiguration(kind, id, afterId, afterHash, controller.signal),
    ]).then(([before, after]) => {
      if (!controller.signal.aborted) setData({ before, after });
    }).catch(error => {
      if (!controller.signal.aborted) setError(getErrorMessage(error));
      controller.abort();
    });
    return () => controller.abort();
  }, [kind, id, beforeId, beforeHash, afterId, afterHash, retry]);
  const titles = { beforeTitle: `基线 · v${baseline.version}`, afterTitle: `候选 · v${candidate.version}` };
  return <section className="grid gap-3" aria-label="配置差异">
    {error ? <ErrorNotice message={error} onRetry={() => { setError(""); setRetry(value => value + 1); }} />
      : !data ? <p role="status" className="text-sm text-muted-foreground">正在读取发布配置…</p>
      : <>
        {Array.from({ length: Math.max(data.before.instructions.length, data.after.instructions.length) }, (_, index) => {
          const before = data.before.instructions[index];
          const after = data.after.instructions[index];
          return before !== after && <EvaluationTextDiff key={index}
            label={index === 0 ? "提示词差异" : `提示词 ${index + 1} 差异`} {...titles} before={before ?? ""} after={after ?? ""} />;
        })}
        <EvaluationTextDiff label={kind === "skill" ? "宿主 Agent 配置" : "发布配置"} {...titles} before={data.before.settings} after={data.after.settings} />
      </>}
  </section>;
}
