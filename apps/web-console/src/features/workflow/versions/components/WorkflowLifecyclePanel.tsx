import { Button } from "../../../../components/beui/components/motion/button/base";
import { Drawer } from "../../../../components/beui/components/motion/drawer";
import { Clock3, GitCommitHorizontal, History, RefreshCw, Rocket, RotateCcw, X } from "lucide-react";
import type { WorkflowVersionSummary } from "../../../../api/index";
import type { WorkflowDraft } from "@orbit/workflow-core";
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
            <span className={props.canPublish ? "ready" : "waiting"}>{props.canPublish ? "可发布" : "等待同步"}</span>
          </div>
          <p>发布会创建不可变快照；之后继续编辑草稿不会改变历史版本。</p>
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
            disabled={!props.canPublish || props.state === "publishing"}
            onClick={props.onPublish}
          >
            <Rocket aria-hidden="true" />
            {props.state === "publishing" ? "正在发布…" : "发布新版本"}
          </Button>
          {props.message ? <div className={`workflow-lifecycle-message ${props.state === "error" ? "error" : ""}`}>{props.message}</div> : null}
        </section>

        {props.open ? <WorkflowRegressionPanel key={props.draft.id} draft={props.draft} versions={props.versions}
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
