import { useEffect, useState } from "react";
import { Button } from "../../../../components/beui/components/motion/button/base";
import { Drawer } from "../../../../components/beui/components/motion/drawer";
import { Clock3, GitCommitHorizontal, History, RefreshCw, Rocket, RotateCcw, X } from "lucide-react";
import type { WorkflowVersionSummary } from "../../../../api/index";
import type { WorkflowDraft, WorkflowRegressionConfiguration } from "@orbit/workflow-core";
import { fetchWorkflowRegression } from "../../../../api/workflow-regression";
import { getErrorMessage } from "../../../../lib/errors/error-factory";
import { WorkflowSchedulesPanel } from "../../schedules/WorkflowSchedulesPanel";
import { WorkflowRegressionPanel } from "../regression/WorkflowRegressionPanel";

function dateTime(value: number): string {
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

/** Workflow 发布与不可变版本轨道。 */
export function WorkflowLifecyclePanel(props: {
  open: boolean;
  draft: WorkflowDraft;
  versions: WorkflowVersionSummary[];
  releaseNotes: string;
  state: "idle" | "loading" | "publishing" | "restoring" | "error";
  message: string;
  canPublish: boolean;
  onReleaseNotesChange: (value: string) => void;
  onPublish: () => void;
  onRestore: (versionId: string) => void;
  onRefresh: () => void;
  onOpenRun: (id: string) => void;
  onEvaluate?: () => void;
  onClose: () => void;
}) {
  const [loaded, setLoaded] = useState<{ id: string; configuration: WorkflowRegressionConfiguration | null }>();
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);
  const [regressionBusy, setRegressionBusy] = useState(false);
  const { open, draft } = props;
  useEffect(() => {
    setLoaded(undefined);
    setLoadError("");
    setRegressionBusy(false);
    if (!open) return;
    const controller = new AbortController();
    void fetchWorkflowRegression(draft.id, controller.signal).then(configuration => {
      if (!controller.signal.aborted) setLoaded({ id: draft.id, configuration });
    }).catch(error => {
      if (!controller.signal.aborted) setLoadError(getErrorMessage(error));
    });
    return () => controller.abort();
  }, [open, draft.id, reload]);
  const configuration = loaded?.id === draft.id ? loaded.configuration : undefined;
  const result = configuration?.result;
  const current = result?.revision === draft.revision ? result : undefined;
  const gateAllowsPublish = !regressionBusy && (configuration === null || current?.status === "passed");
  const ready = props.canPublish && gateAllowsPublish && (props.state === "idle" || props.state === "error");
  const gateStatus = regressionBusy ? "正在验证回归" : configuration === undefined ? "正在读取回归状态"
    : configuration === null ? "尚未配置回归用例" : current?.status === "passed" ? "发布前回归通过"
    : current?.status === "failed" ? "发布前回归失败" : result ? "草稿已变更，请重新回归" : "当前草稿尚未通过回归";
  return (
    <Drawer
      open={props.open}
      onOpenChange={open => { if (!open) props.onClose(); }}
      className="workflow-lifecycle-panel"
      backdropClassName="workflow-lifecycle-scrim"
      ariaLabel="发布与版本"
      labels={{ close: "关闭发布与版本面板" }}
    >
        <header className="workflow-lifecycle-head">
          <div>
            <span className="workflow-lifecycle-eyebrow"><GitCommitHorizontal aria-hidden="true" />版本轨道</span>
            <h3>发布与版本</h3>
            <p>{props.draft.name} · 草稿 rev {props.draft.revision}</p>
          </div>
          <Button variant="ghost" size="sm" type="button" className="workflow-lifecycle-close" aria-label="关闭" onClick={props.onClose}><X aria-hidden="true" /></Button>
        </header>

        <section className="workflow-release-card">
          <div className="workflow-release-title">
            <span><Rocket aria-hidden="true" />发布当前草稿</span>
            <span className={ready ? "ready" : "waiting"}>{ready ? "可发布" : "待发布"}</span>
          </div>
          <p>{loadError || gateStatus}</p>
          {current?.status === "failed" && current.failures.length ? <p className="break-words">
            未通过用例：{[...new Set(current.failures.map(failure => failure.name))].join("、")}
          </p> : null}
          {loadError ? <Button type="button" variant="ghost" size="sm" onClick={() => setReload(value => value + 1)}>重新读取回归状态</Button> : null}
          <label>
            <span>发布说明</span>
            <textarea
              rows={3}
              maxLength={500}
              value={props.releaseNotes}
              placeholder="例如：补齐审批分支并调整输出字段"
              onChange={(event) => props.onReleaseNotesChange(event.target.value)}
            />
          </label>
          <Button variant="ghost" size="sm"
            type="button"
            className="workflow-release-submit"
            disabled={!ready}
            onClick={props.onPublish}
          >
            <Rocket aria-hidden="true" />
            {props.state === "publishing" ? "正在发布…" : "发布新版本"}
          </Button>
          {props.message ? <div className={`workflow-lifecycle-message ${props.state === "error" ? "error" : ""}`}>{props.message}</div> : null}
        </section>

        {open && configuration !== undefined ? <WorkflowRegressionPanel key={draft.id} draft={draft} versions={props.versions}
          configuration={configuration} onChange={value => setLoaded({ id: draft.id, configuration: value })} onBusy={setRegressionBusy}
          canRun={props.canPublish && (props.state === "idle" || props.state === "error")} onOpenRun={props.onOpenRun} /> : null}

        {props.open ? <WorkflowSchedulesPanel key={props.draft.id} workflowId={props.draft.id} versions={props.versions} onOpenRun={props.onOpenRun} /> : null}

        <section className="workflow-version-section">
          <div className="workflow-version-section-head">
            <div><History aria-hidden="true" /><span>历史版本</span><strong>{props.versions.length}</strong></div>
            <div>
              {props.onEvaluate && <Button variant="ghost" size="sm" type="button" disabled={props.versions.length < 2} onClick={props.onEvaluate}>版本评测</Button>}
              <Button variant="ghost" size="sm" type="button" aria-label="刷新版本列表" title="刷新版本列表" onClick={props.onRefresh}><RefreshCw aria-hidden="true" /></Button>
            </div>
          </div>

          {props.state === "loading" ? <div className="workflow-version-empty">正在读取版本轨道…</div> : null}
          {props.state !== "loading" && props.versions.length === 0 ? (
            <div className="workflow-version-empty">还没有发布版本。填写说明并发布首个不可变快照。</div>
          ) : null}
          <div className="workflow-version-list">
            {props.versions.map((version, index) => (
              <article key={version.id} className="workflow-version-item">
                <div className="workflow-version-line" aria-hidden="true"><span /></div>
                <div className="workflow-version-copy">
                  <div className="workflow-version-title">
                    <strong>v{version.version}</strong>
                    {index === 0 ? <span>最新发布</span> : null}
                  </div>
                  <p>{version.releaseNotes || "未填写发布说明"}</p>
                  <div className="workflow-version-meta">
                    <span><Clock3 aria-hidden="true" />{dateTime(version.createdAt)}</span>
                    <span>{version.nodeCount} 节点</span>
                    <span>{version.edgeCount} 连线</span>
                  </div>
                  <code title={version.contentHash}>{version.contentHash.slice(0, 12)}</code>
                  <Button variant="ghost" size="sm"
                    type="button"
                    className="workflow-version-restore"
                    disabled={props.state === "restoring"}
                    onClick={() => props.onRestore(version.id)}
                  ><RotateCcw aria-hidden="true" />创建恢复草稿</Button>
                </div>
              </article>
            ))}
          </div>
        </section>
    </Drawer>
  );
}
