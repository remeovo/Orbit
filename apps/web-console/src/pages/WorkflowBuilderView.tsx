import { AgentBuilderDialog } from "../features/agent-builder/AgentBuilderDialog";
import { Button } from "../components/beui/components/motion/button/base";
import { ErrorNotice } from "../components/feedback/ErrorNotice";
import { getErrorMessage, UserInputError } from "../lib/errors/error-factory";
import { forwardRef, lazy, Suspense, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import {
  ApiRequestError,
  autoSaveWorkflowDraft,
  createDraftFromWorkflowVersion,
  createWorkflowDraftRemote,
  deleteWorkflowDraftRemote,
  fetchWorkflowDraft,
  fetchWorkflowDrafts,
  fetchWorkflowVersions,
  importWorkflowDraft,
  publishWorkflowDraft,
  saveWorkflowDraftRemote,
  type WorkflowVersionSummary,
} from "../api/index";
import { useWorkflowListValidation } from "../features/workflow/lib/use-workflow-list-validation";
import { WorkflowList } from "../features/workflow/components/WorkflowList";
import { clearWorkflowRecovery, readWorkflowRecovery, writeWorkflowRecovery } from "../features/workflow/lib/workflow-recovery-cache";
import { createWorkflowDraft } from "../features/workflow/lib/workflow-store";
import type { WorkflowDraft } from "../features/workflow/lib/workflow-types";
import { WorkflowLifecyclePanel } from "../features/workflow/versions/components/WorkflowLifecyclePanel";
import type { WorkflowSaveState } from "../features/workflow/editor/workflow-editor-types";
import type { ThemeMode } from "../features/settings/lib/theme";
import "../features/workflow/runs/workflow-run-center.css";

const WorkflowRunCenter = lazy(() => import("../features/workflow/runs/components/WorkflowRunCenter").then(({ WorkflowRunCenter }) => ({ default: WorkflowRunCenter })));
const workflowTabs = [{ id: "workflows", label: "工作流" }, { id: "runs", label: "运行中心" }] as const;

const WorkflowCanvas = lazy(() => import("../features/workflow/components/WorkflowCanvas").then(({ WorkflowCanvas }) => ({ default: WorkflowCanvas })));

type DraftConflict = { local: WorkflowDraft; remote: WorkflowDraft };
type LifecycleState = "idle" | "loading" | "publishing" | "restoring" | "error";

function conflictFromError(error: unknown, local: WorkflowDraft): DraftConflict | null {
  if (!(error instanceof ApiRequestError) || error.code !== "WORKFLOW_REVISION_CONFLICT") return null;
  const current = error.metadata.current;
  if (!current || typeof current !== "object" || (current as { schemaVersion?: unknown }).schemaVersion !== 2) return null;
  return { local, remote: current as WorkflowDraft };
}

/** 供工作台导航等待画布接受草稿切换。 */
export type WorkflowBuilderHandle = { openDraft: (id: string, signal?: AbortSignal) => Promise<void> };

type WorkflowBuilderProps = {
  requestedWorkflowId?: string; onConsumeWorkflow?: () => void;
  onAgentsChanged?: () => void | Promise<void>;
  active: boolean;
  query: string;
  theme: ThemeMode;
  onThemeToggle: () => void;
  chatRequest?: string;
  onConsumeChatRequest?: () => void;
  onEvaluate?: (id: string) => void;
};

/** Workflow Builder 入口：BFF 保存 Workflow 草稿，localStorage 保存未提交恢复副本。 */
export const WorkflowBuilderView = forwardRef<WorkflowBuilderHandle, WorkflowBuilderProps>(function WorkflowBuilderView({
  active, query, theme, onThemeToggle, chatRequest, onConsumeChatRequest, onAgentsChanged, requestedWorkflowId, onConsumeWorkflow, onEvaluate,
}, ref) {
  const tabsId = useId();
  const tabsBar = useRef<HTMLElement>(null);
  const [tab, setTab] = useState<typeof workflowTabs[number]["id"]>("workflows");
  const [centerVisited, setCenterVisited] = useState(false);
  const editorActive = active && tab === "workflows";
  useLayoutEffect(() => {
    if (active) tabsBar.current?.closest(".view")?.scrollTo({ top: 0 });
  }, [active, tab]);

  function chooseTab(value: typeof tab) {
    if (value === "runs") setCenterVisited(true);
    setTab(value);
  }

  const [composition, setComposition] = useState<{ requirement: string }>();
  useEffect(() => {
    if (chatRequest === undefined) return;
    setTab("workflows");
    setComposition({ requirement: chatRequest });
    onConsumeChatRequest?.();
  }, [chatRequest, onConsumeChatRequest]);
  const [drafts, setDrafts] = useState<WorkflowDraft[]>([]);
  const [mode, setMode] = useState<"list" | "canvas">("list");
  const [editing, setEditing] = useState<WorkflowDraft | null>(null);
  const [loadState, setLoadState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [saveState, setSaveState] = useState<WorkflowSaveState>("idle");
  const [message, setMessage] = useState("");
  const [conflict, setConflict] = useState<DraftConflict | null>(null);
  const [canvasGeneration, setCanvasGeneration] = useState(0);
  const [hasPendingChanges, setHasPendingChanges] = useState(false);
  const [lifecycleOpen, setLifecycleOpen] = useState(false);
  const [requestedRunId, setRequestedRunId] = useState<string>();
  const [lifecycleState, setLifecycleState] = useState<LifecycleState>("idle");
  const [lifecycleMessage, setLifecycleMessage] = useState("");
  const [releaseNotes, setReleaseNotes] = useState("");
  const [versions, setVersions] = useState<WorkflowVersionSummary[]>([]);
  const listValidation = useWorkflowListValidation(editorActive && mode === "list" && loadState === "ready", drafts);
  const editingRef = useRef<WorkflowDraft | null>(null);
  const unsavedDraftRef = useRef<WorkflowDraft | null>(null);
  const manualSaveInFlightRef = useRef(false);
  const autoSaveInFlightRef = useRef(false);
  const pendingAutoSaveRef = useRef<WorkflowDraft | null>(null);

  const adoptEditing = useCallback((draft: WorkflowDraft | null) => {
    editingRef.current = draft;
    setEditing(draft);
  }, []);

  const updateDraftList = useCallback((draft: WorkflowDraft) => {
    setDrafts((current) => [draft, ...current.filter((item) => item.id !== draft.id)].sort((left, right) => right.updatedAt - left.updatedAt));
  }, []);

  const loadDrafts = useCallback(async () => {
    setLoadState("loading");
    setMessage("");
    try {
      setDrafts(await fetchWorkflowDrafts());
      setLoadState("ready");
    } catch (error) {
      setLoadState("error");
      setMessage(getErrorMessage(error));
    }
  }, []);

  const loadVersions = useCallback(async (workflowId: string) => {
    setLifecycleState("loading");
    setLifecycleMessage("");
    try {
      setVersions(await fetchWorkflowVersions(workflowId));
      setLifecycleState("idle");
    } catch (error) {
      setLifecycleState("error");
      setLifecycleMessage(getErrorMessage(error));
    }
  }, []);

  useEffect(() => {
    if (active && mode === "list") void loadDrafts();
  }, [active, mode, loadDrafts]);

  function trackChanges(draft: WorkflowDraft | null) {
    unsavedDraftRef.current = draft;
    setHasPendingChanges(Boolean(draft));
  }

  function assertCanSwitchDraft() {
    if (editingRef.current && (unsavedDraftRef.current || manualSaveInFlightRef.current || autoSaveInFlightRef.current || pendingAutoSaveRef.current || conflict)) {
      throw new UserInputError("当前画布有未保存修改，请先保存后再打开另一工作流。");
    }
  }

  async function openDraft(id: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const previousId = editingRef.current?.id;
    if (previousId === id) { setTab("workflows"); return; }
    assertCanSwitchDraft();
    const serverDraft = await fetchWorkflowDraft(id, signal);
    signal?.throwIfAborted();
    if (editingRef.current?.id === id) { setTab("workflows"); return; }
    assertCanSwitchDraft();
    if (editingRef.current?.id !== previousId) throw new UserInputError("画布已切换，请重新打开此流程。");
    const recovery = readWorkflowRecovery(window.localStorage, serverDraft);
    adoptEditing(recovery ? { ...recovery, revision: serverDraft.revision, createdAt: serverDraft.createdAt } : serverDraft);
    setSaveState(recovery ? "error" : "saved");
    trackChanges(recovery);
    setMessage(recovery ? "已恢复浏览器中尚未提交的修改。" : "");
    setConflict(null);
    setLifecycleOpen(false);
    setVersions([]);
    setRequestedRunId(undefined);
    setCanvasGeneration(value => value + 1);
    setMode("canvas");
    setTab("workflows");
  }

  useImperativeHandle(ref, () => ({ openDraft }));

  useEffect(() => {
    if (!active || !requestedWorkflowId) return;
    onConsumeWorkflow?.();
    void handleEdit(requestedWorkflowId);
  }, [active, requestedWorkflowId]);

  async function handleEdit(id: string): Promise<void> {
    try {
      await openDraft(id);
    } catch (error) {
      setLoadState("error");
      setMessage(getErrorMessage(error));
    }
  }

  async function handleNew(): Promise<void> {
    setMessage("");
    try {
      const created = await createWorkflowDraftRemote(createWorkflowDraft());
      updateDraftList(created);
      adoptEditing(created);
      setSaveState("saved");
      trackChanges(null);
      setConflict(null);
      setLifecycleOpen(false);
      setVersions([]);
      setCanvasGeneration((value) => value + 1);
      setMode("canvas");
    } catch (error) {
      setLoadState("error");
      setMessage(getErrorMessage(error));
    }
  }

  function applySavedDraft(saved: WorkflowDraft, submitted: WorkflowDraft | null, confirmation: string) {
    updateDraftList(saved);
    if (editingRef.current?.id !== saved.id) return;
    adoptEditing(saved);
    const latest = unsavedDraftRef.current;
    // 保存期间可能有新编辑，将恢复副本更新为最新的服务端 revision。
    if (latest && latest !== submitted) {
      writeWorkflowRecovery(window.localStorage, saved.revision, latest);
      setSaveState("idle");
      setMessage("有修改正在等待自动保存…");
      return;
    }
    clearWorkflowRecovery(window.localStorage, saved.id);
    trackChanges(null);
    setSaveState("saved");
    setMessage(confirmation);
  }

  async function flushAutoSave(): Promise<void> {
    if (manualSaveInFlightRef.current || autoSaveInFlightRef.current || conflict) return;
    autoSaveInFlightRef.current = true;
    try {
      while (pendingAutoSaveRef.current) {
        const local = pendingAutoSaveRef.current;
        pendingAutoSaveRef.current = null;
        const base = editingRef.current;
        if (!base || base.id !== local.id) break;
        setSaveState("saving");
        try {
          const saved = await autoSaveWorkflowDraft(base.id, base.revision, local);
          applySavedDraft(saved, local, "已自动保存到本地 BFF");
        } catch (error) {
          const nextConflict = conflictFromError(error, local);
          if (nextConflict) {
            pendingAutoSaveRef.current = null;
            setConflict(nextConflict);
            setSaveState("conflict");
            setMessage("检测到服务端 revision 冲突，请选择恢复方式。 ");
            break;
          }
          setSaveState("error");
          setMessage(getErrorMessage(error));
          break;
        }
      }
    } finally {
      autoSaveInFlightRef.current = false;
    }
  }

  function handleAutoSave(draft: WorkflowDraft): void {
    if (unsavedDraftRef.current !== draft) return;
    pendingAutoSaveRef.current = draft;
    void flushAutoSave();
  }

  function handleRecoveryChange(draft: WorkflowDraft): void {
    const serverRevision = editingRef.current?.revision ?? draft.revision;
    writeWorkflowRecovery(window.localStorage, serverRevision, draft);
    trackChanges(draft);
    if (!manualSaveInFlightRef.current && !autoSaveInFlightRef.current) {
      setSaveState("idle");
      setMessage("有修改正在等待自动保存…");
    }
  }

  async function handleSave(draft: WorkflowDraft): Promise<void> {
    const base = editingRef.current;
    if (!base || manualSaveInFlightRef.current || autoSaveInFlightRef.current) return;
    const submitted = unsavedDraftRef.current;
    pendingAutoSaveRef.current = null;
    manualSaveInFlightRef.current = true;
    setSaveState("saving");
    try {
      const saved = await saveWorkflowDraftRemote(base.id, base.revision, draft);
      applySavedDraft(saved, submitted, "草稿已保存");
    } catch (error) {
      const nextConflict = conflictFromError(error, draft);
      if (nextConflict) {
        setConflict(nextConflict);
        setSaveState("conflict");
        setMessage("检测到服务端 revision 冲突，请选择恢复方式。 ");
        return;
      }
      setSaveState("error");
      setMessage(getErrorMessage(error));
      return;
    } finally {
      manualSaveInFlightRef.current = false;
    }
    if (pendingAutoSaveRef.current) void flushAutoSave();
  }

  async function handleDelete(id: string): Promise<void> {
    const draft = drafts.find((item) => item.id === id);
    if (!draft) return;
    try {
      await deleteWorkflowDraftRemote(id, draft.revision);
      clearWorkflowRecovery(window.localStorage, id);
      setDrafts((current) => current.filter((item) => item.id !== id));
    } catch (error) {
      await loadDrafts();
      // 刷新列表后保留删除失败提示，避免被加载状态清空。
      setLoadState("error");
      setMessage(getErrorMessage(error));
    }
  }

  function handleBack(): void {
    pendingAutoSaveRef.current = null;
    adoptEditing(null);
    trackChanges(null);
    setConflict(null);
    setLifecycleOpen(false);
    setMode("list");
  }

  function useRemoteConflictDraft(): void {
    if (!conflict) return;
    clearWorkflowRecovery(window.localStorage, conflict.remote.id);
    adoptEditing(conflict.remote);
    updateDraftList(conflict.remote);
    setConflict(null);
    setSaveState("saved");
    trackChanges(null);
    setMessage("已加载服务端最新草稿。 ");
    setCanvasGeneration((value) => value + 1);
  }

  async function overwriteConflictWithLocal(): Promise<void> {
    if (!conflict) return;
    try {
      const saved = await saveWorkflowDraftRemote(conflict.remote.id, conflict.remote.revision, conflict.local);
      clearWorkflowRecovery(window.localStorage, saved.id);
      adoptEditing(saved);
      updateDraftList(saved);
      setConflict(null);
      setSaveState("saved");
      trackChanges(null);
      setMessage("本地修改已基于最新 revision 保存。 ");
    } catch (error) {
      setMessage(getErrorMessage(error));
    }
  }

  async function saveConflictAsCopy(): Promise<void> {
    if (!conflict) return;
    try {
      const copy = await importWorkflowDraft({ ...conflict.local, name: `${conflict.local.name} · 冲突副本` });
      clearWorkflowRecovery(window.localStorage, conflict.local.id);
      adoptEditing(copy);
      updateDraftList(copy);
      setConflict(null);
      setSaveState("saved");
      trackChanges(null);
      setMessage("已将本地修改另存为独立草稿。 ");
      setCanvasGeneration((value) => value + 1);
    } catch (error) {
      setMessage(getErrorMessage(error));
    }
  }

  function openLifecycle(): void {
    const draft = editingRef.current;
    if (!draft) return;
    setLifecycleOpen(true);
    void loadVersions(draft.id);
  }

  async function handlePublish(): Promise<void> {
    const draft = editingRef.current;
    if (!draft || hasPendingChanges || saveState === "saving" || saveState === "conflict" || saveState === "error") return;
    setLifecycleState("publishing");
    setLifecycleMessage("");
    try {
      const version = await publishWorkflowDraft(draft.id, draft.revision, releaseNotes);
      setReleaseNotes("");
      setLifecycleMessage(`v${version.version} 已发布，内容 Hash ${version.contentHash.slice(0, 12)}。`);
      setVersions(await fetchWorkflowVersions(draft.id));
      setLifecycleState("idle");
    } catch (error) {
      const nextConflict = conflictFromError(error, draft);
      if (nextConflict) {
        setConflict(nextConflict);
        setSaveState("conflict");
        setLifecycleOpen(false);
        setMessage("发布前检测到服务端 revision 冲突，请先选择恢复方式。 ");
        return;
      }
      setLifecycleState("error");
      setLifecycleMessage(getErrorMessage(error));
    }
  }

  async function handleRestoreVersion(versionId: string): Promise<void> {
    const draft = editingRef.current;
    if (!draft) return;
    setLifecycleState("restoring");
    setLifecycleMessage("");
    try {
      const restored = await createDraftFromWorkflowVersion(draft.id, versionId);
      updateDraftList(restored);
      adoptEditing(restored);
      trackChanges(null);
      setSaveState("saved");
      setLifecycleOpen(false);
      setVersions([]);
      setMessage("已从历史版本创建独立恢复草稿，原版本保持不变。 ");
      setCanvasGeneration((value) => value + 1);
    } catch (error) {
      setLifecycleState("error");
      setLifecycleMessage(getErrorMessage(error));
    }
  }

  const compositionPanel = composition && editorActive ? <AgentBuilderDialog
    mode="workflow" chatRequest={composition.requirement}
    onClose={() => { setComposition(undefined); void loadDrafts(); void onAgentsChanged?.(); }}
    onApplied={loadDrafts} onOpenAgent={async () => {}}
    onOpenWorkflow={async id => {
      if (hasPendingChanges) throw new Error("请先保存当前画布，再打开生成的草稿。");
      const draft = await fetchWorkflowDraft(id);
      await loadDrafts(); await handleEdit(draft.id); await onAgentsChanged?.(); setComposition(undefined);
    }}
  /> : null;

  const editorPanelId = `${tabsId}-workflows-panel`;
  const centerPanelId = `${tabsId}-runs-panel`;
  const tabs = <nav ref={tabsBar} role="tablist" aria-label="Workflow 工作区" className={`workflow-workspace-tabs ${active ? "" : "view-hide"}`}>
    {workflowTabs.map(item => <button key={item.id} type="button" role="tab" id={`${tabsId}-${item.id}`}
      aria-controls={`${tabsId}-${item.id}-panel`} aria-selected={tab === item.id} tabIndex={tab === item.id ? 0 : -1}
      onClick={() => chooseTab(item.id)} onKeyDown={event => {
        const next = event.key === "Home" ? "workflows" : event.key === "End" ? "runs"
          : event.key === "ArrowLeft" || event.key === "ArrowRight" ? (item.id === "runs" ? "workflows" : "runs") : undefined;
        if (!next) return;
        event.preventDefault();
        chooseTab(next);
        document.getElementById(`${tabsId}-${next}`)?.focus();
      }}>{item.label}</button>)}
  </nav>;
  const centerPanel = <section role="tabpanel" data-view="workflow-run-center" id={centerPanelId} aria-labelledby={`${tabsId}-runs`}
    className={`view-pad ${active && tab === "runs" ? "" : "view-hide"}`}>
    {centerVisited && <Suspense fallback={<p role="status">正在加载运行中心…</p>}>
      <WorkflowRunCenter active={active && tab === "runs"} workflows={drafts} />
    </Suspense>}
  </section>;

  return <>{tabs}{mode === "canvas" && editing ? (
      <section role="tabpanel" id={editorPanelId} aria-labelledby={`${tabsId}-workflows`} className={`view-pad builder-canvas ${editorActive ? "" : "view-hide"}`} data-view="builder" data-mode="canvas">
        {conflict ? (
          <div className={`workflow-sync-banner ${saveState}`} role={saveState === "error" || saveState === "conflict" ? "alert" : "status"}>
            <span>{message || "草稿同步状态"}</span>
            {conflict ? (
              <div>
                <Button variant="ghost" size="sm" type="button" onClick={useRemoteConflictDraft}>使用服务器版本</Button>
                <Button variant="ghost" size="sm" type="button" onClick={() => void overwriteConflictWithLocal()}>保留本地修改</Button>
                <Button variant="ghost" size="sm" type="button" onClick={() => void saveConflictAsCopy()}>另存为副本</Button>
              </div>
            ) : null}
          </div>
        ) : null}
        <Suspense fallback={<p className="workflow-list-status" role="status">正在加载工作流画布…</p>}>
          <WorkflowCanvas
            key={`${editing.id}:${canvasGeneration}`}
            initial={editing}
            active={editorActive}
            theme={theme}
            onThemeToggle={onThemeToggle}
            saveState={saveState}
            saveMessage={message}
            onSave={handleSave}
            onAutoSave={handleAutoSave}
            onRecoveryChange={handleRecoveryChange}
            onBack={handleBack}
            onOpenLifecycle={openLifecycle}
            requestedRunId={requestedRunId}
            onConsumeRun={() => setRequestedRunId(undefined)}
          />
        </Suspense>
        {compositionPanel}
        <WorkflowLifecyclePanel
          open={lifecycleOpen && editorActive}
          draft={editing}
          versions={versions}
          releaseNotes={releaseNotes}
          state={lifecycleState}
          message={lifecycleMessage}
          canPublish={!hasPendingChanges && saveState !== "saving" && saveState !== "conflict" && saveState !== "error"}
          onReleaseNotesChange={setReleaseNotes}
          onPublish={() => { void handlePublish(); }}
          onRestore={(versionId) => { void handleRestoreVersion(versionId); }}
          onRefresh={() => { void loadVersions(editing.id); }}
          onOpenRun={id => { setRequestedRunId(id); setLifecycleOpen(false); }}
          onEvaluate={onEvaluate ? () => { setLifecycleOpen(false); onEvaluate(editing.id); } : undefined}
          onClose={() => setLifecycleOpen(false)}
        />
      </section>
  ) : (
    <section role="tabpanel" id={editorPanelId} aria-labelledby={`${tabsId}-workflows`} className={`view-pad ${editorActive ? "" : "view-hide"}`} data-view="builder">
      {loadState === "loading" ? <div className="workflow-list-status">正在加载服务端 Workflow 草稿…</div> : null}
      {message ? loadState === "error" ? <ErrorNotice message={message} onRetry={() => void loadDrafts()} /> : <div className="workflow-list-status">{message}</div> : null}
      {compositionPanel}
      <WorkflowList onCompose={() => setComposition({ requirement: "" })} validations={listValidation.items} validationState={listValidation.state} validationMessage={listValidation.message} onRefreshValidation={listValidation.refresh} drafts={drafts} query={query} onEdit={(draft) => { void handleEdit(draft.id); }} onNew={() => { void handleNew(); }} onDelete={(id) => { void handleDelete(id); }} />
    </section>
  )}{centerPanel}</>;
});
