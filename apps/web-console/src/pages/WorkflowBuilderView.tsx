import { AgentBuilderDialog } from "../features/agent-builder/AgentBuilderDialog";
import { Button } from "../components/beui/components/motion/button/base";
import { ErrorNotice } from "../components/feedback/ErrorNotice";
import { getErrorMessage } from "../lib/errors/error-factory";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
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

const WorkflowCanvas = lazy(() => import("../features/workflow/components/WorkflowCanvas").then(({ WorkflowCanvas }) => ({ default: WorkflowCanvas })));

type DraftConflict = { local: WorkflowDraft; remote: WorkflowDraft };
type LifecycleState = "idle" | "loading" | "publishing" | "restoring" | "error";

function conflictFromError(error: unknown, local: WorkflowDraft): DraftConflict | null {
  if (!(error instanceof ApiRequestError) || error.code !== "WORKFLOW_REVISION_CONFLICT") return null;
  const current = error.metadata.current;
  if (!current || typeof current !== "object" || (current as { schemaVersion?: unknown }).schemaVersion !== 2) return null;
  return { local, remote: current as WorkflowDraft };
}

/** Workflow Builder 入口：BFF 保存 Workflow 草稿，localStorage 保存未提交恢复副本。 */
export function WorkflowBuilderView({ active, query, theme, onThemeToggle, chatRequest, onConsumeChatRequest, onAgentsChanged, requestedWorkflowId, onConsumeWorkflow }: {
  requestedWorkflowId?: string; onConsumeWorkflow?: () => void;
  onAgentsChanged?: () => void | Promise<void>;
  active: boolean;
  query: string;
  theme: ThemeMode;
  onThemeToggle: () => void;
  chatRequest?: string;
  onConsumeChatRequest?: () => void;
}) {
  const [composition, setComposition] = useState<{ requirement: string }>();
  useEffect(() => {
    if (chatRequest === undefined) return;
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
  const listValidation = useWorkflowListValidation(active && mode === "list" && loadState === "ready", drafts);
  const editingRef = useRef<WorkflowDraft | null>(null);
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
    if (active) void loadDrafts();
  }, [active, loadDrafts]);

  useEffect(() => {
    if (!active || !requestedWorkflowId) return;
    onConsumeWorkflow?.();
    if (hasPendingChanges || autoSaveInFlightRef.current || pendingAutoSaveRef.current) { setMessage("当前画布有未保存修改，请先保存或撤销后再打开另一工作流。"); return; }
    void fetchWorkflowDraft(requestedWorkflowId).then(handleEdit).catch(cause => setMessage(getErrorMessage(cause)));
  }, [active, requestedWorkflowId]);

  async function handleEdit(draft: WorkflowDraft): Promise<void> {
    setMessage("");
    try {
      const serverDraft = await fetchWorkflowDraft(draft.id);
      const recovery = readWorkflowRecovery(window.localStorage, serverDraft);
      adoptEditing(recovery ? { ...recovery, revision: serverDraft.revision, createdAt: serverDraft.createdAt } : serverDraft);
      setSaveState(recovery ? "error" : "saved");
      setHasPendingChanges(Boolean(recovery));
      setMessage(recovery ? "已恢复浏览器中尚未提交的修改。" : "");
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

  async function handleNew(): Promise<void> {
    setMessage("");
    try {
      const created = await createWorkflowDraftRemote(createWorkflowDraft());
      updateDraftList(created);
      adoptEditing(created);
      setSaveState("saved");
      setHasPendingChanges(false);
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

  async function flushAutoSave(): Promise<void> {
    if (autoSaveInFlightRef.current || conflict) return;
    autoSaveInFlightRef.current = true;
    setSaveState("saving");
    try {
      while (pendingAutoSaveRef.current) {
        const local = pendingAutoSaveRef.current;
        pendingAutoSaveRef.current = null;
        const base = editingRef.current;
        if (!base || base.id !== local.id) break;
        try {
          const saved = await autoSaveWorkflowDraft(base.id, base.revision, local);
          adoptEditing(saved);
          updateDraftList(saved);
          clearWorkflowRecovery(window.localStorage, saved.id);
          setSaveState("saved");
          setHasPendingChanges(false);
          setMessage("已自动保存到本地 BFF");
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
    pendingAutoSaveRef.current = draft;
    void flushAutoSave();
  }

  function handleRecoveryChange(draft: WorkflowDraft): void {
    const serverRevision = editingRef.current?.revision ?? draft.revision;
    writeWorkflowRecovery(window.localStorage, serverRevision, draft);
    setHasPendingChanges(true);
    setSaveState("idle");
    setMessage("有修改正在等待自动保存…");
  }

  async function handleSave(draft: WorkflowDraft): Promise<void> {
    const base = editingRef.current;
    if (!base) return;
    pendingAutoSaveRef.current = null;
    setSaveState("saving");
    try {
      const saved = await saveWorkflowDraftRemote(base.id, base.revision, draft);
      clearWorkflowRecovery(window.localStorage, saved.id);
      updateDraftList(saved);
      adoptEditing(saved);
      setSaveState("saved");
      setHasPendingChanges(false);
      setMessage("草稿已保存");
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
    }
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

  async function handleBack(): Promise<void> {
    pendingAutoSaveRef.current = null;
    adoptEditing(null);
    setConflict(null);
    setLifecycleOpen(false);
    setMode("list");
    await loadDrafts();
  }

  function useRemoteConflictDraft(): void {
    if (!conflict) return;
    clearWorkflowRecovery(window.localStorage, conflict.remote.id);
    adoptEditing(conflict.remote);
    updateDraftList(conflict.remote);
    setConflict(null);
    setSaveState("saved");
    setHasPendingChanges(false);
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
      setHasPendingChanges(false);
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
      setHasPendingChanges(false);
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
      setHasPendingChanges(false);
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

  const compositionPanel = composition && active ? <AgentBuilderDialog
    mode="workflow" chatRequest={composition.requirement}
    onClose={() => { setComposition(undefined); void loadDrafts(); void onAgentsChanged?.(); }}
    onApplied={loadDrafts} onOpenAgent={async () => {}}
    onOpenWorkflow={async id => {
      if (hasPendingChanges) throw new Error("请先保存当前画布，再打开生成的草稿。");
      const draft = await fetchWorkflowDraft(id);
      await loadDrafts(); await handleEdit(draft); await onAgentsChanged?.(); setComposition(undefined);
    }}
  /> : null;

  if (mode === "canvas" && editing) {
    return (
      <section className={`view-pad builder-canvas ${active ? "" : "view-hide"}`} data-view="builder" data-mode="canvas">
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
            theme={theme}
            onThemeToggle={onThemeToggle}
            saveState={saveState}
            saveMessage={message}
            onSave={handleSave}
            onAutoSave={handleAutoSave}
            onRecoveryChange={handleRecoveryChange}
            onBack={() => { void handleBack(); }}
            onOpenLifecycle={openLifecycle}
            requestedRunId={requestedRunId}
            onConsumeRun={() => setRequestedRunId(undefined)}
          />
        </Suspense>
        {compositionPanel}
        <WorkflowLifecyclePanel
          open={lifecycleOpen && active}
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
          onClose={() => setLifecycleOpen(false)}
        />
      </section>
    );
  }

  return (
    <section className={`view-pad ${active ? "" : "view-hide"}`} data-view="builder">
      {loadState === "loading" ? <div className="workflow-list-status">正在加载服务端 Workflow 草稿…</div> : null}
      {message ? loadState === "error" ? <ErrorNotice message={message} onRetry={() => void loadDrafts()} /> : <div className="workflow-list-status">{message}</div> : null}
      {compositionPanel}
      <WorkflowList onCompose={() => setComposition({ requirement: "" })} validations={listValidation.items} validationState={listValidation.state} validationMessage={listValidation.message} onRefreshValidation={listValidation.refresh} drafts={drafts} query={query} onEdit={(draft) => { void handleEdit(draft); }} onNew={() => { void handleNew(); }} onDelete={(id) => { void handleDelete(id); }} />
    </section>
  );
}
