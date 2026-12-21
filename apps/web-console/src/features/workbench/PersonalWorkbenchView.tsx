import { useEffect, useId, useRef, useState } from "react";
import { PanelRightClose, PanelRightOpen } from "lucide-react";
import { PERSONAL_WORKBENCH_FILE_MODEL, type AgentSpace, type BrowserIdentitySession, type OrganizationModelConnectionsPage, type WorkbenchHistoryPage, type WorkbenchSession, type WorkbenchSessionView, type WorkbenchMessageInput } from "@orbit/runtime-contracts";
import { jsonRequest, requestJson } from "../../api/client";
import { Button } from "../../components/beui/components/motion/button/base";
import { ChatSurface } from "../chat/components/ChatSurface";
import { SpaceWorkflowRunPanel } from "../agent-spaces/SpaceWorkflowRunPanel";
import { WorkbenchSpacePanel, type SpacePanelTab } from "../agent-spaces/WorkbenchSpacePanel";
import { SpacePromptFiles } from "../agent-spaces/SpacePromptFiles";
import { useWorkbenchSpace } from "../agent-spaces/use-workbench-space";
import { useTenantTask } from "../tenant-skills/use-tenant-task";
import "./personal-workbench.css";

/** SaaS 会话按账号和归属恢复选择，文件和执行权限由服务端复查。 */
export function PersonalWorkbenchView({ session, initialSpace, onSessionInvalid, csvEnabled = true, workflowEnabled = false }: {
  session: BrowserIdentitySession; initialSpace?: string; onSessionInvalid: () => void; csvEnabled?: boolean; workflowEnabled?: boolean;
}) {
  const organization = session.scope !== "personal";
  const root = `/api/${organization ? "organization" : "personal"}-workbench/sessions`;
  const storageKey = organization ? `orbit:organization-conversation:${JSON.stringify([session.issuer, session.tenantId, session.user.subject])}`
    : `orbit:personal-conversation:${session.tenantId}`;
  const panelId = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const { run, busy, error, setError } = useTenantTask(onSessionInvalid);
  const [spaces, setSpaces] = useState<AgentSpace[]>([]);
  const [sessions, setSessions] = useState<WorkbenchSession[]>([]);
  const [models, setModels] = useState<OrganizationModelConnectionsPage["connections"]>([]);
  const [model, setModel] = useState("");
  const [workspace, setWorkspace] = useState(initialSpace ?? "");
  const [selected, setSelected] = useState(() => initialSpace ? "" : sessionStorage.getItem(storageKey) ?? "");
  const [loaded, setLoaded] = useState<WorkbenchSessionView>();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [open, setOpen] = useState(true);
  const [tabs, setTabs] = useState<Record<string, SpacePanelTab>>({});
  const [cursor, setCursor] = useState<string>();
  const [refresh, setRefresh] = useState(0);
  const pending = useRef<{ id: string; input: WorkbenchMessageInput }>();
  const selection = useRef(selected); selection.current = selected;
  const view = loaded?.id === selected ? loaded : undefined;
  const spaceId = selected ? view?.workspaceId ?? "" : workspace;
  const currentSpace = spaces.find(item => item.id === spaceId);
  const draftKey = selected || `draft:${spaceId}`;
  const draft = drafts[draftKey] ?? "";
  const activeTurn = view?.turns.at(-1);
  const running = activeTurn?.status === "running";
  const workflowRuns = view?.turns.flatMap(turn => turn.workflowRun && (turn.status === "succeeded" || turn.status === "interrupted"
    || turn.error?.code === "WORKBENCH_WORKFLOW_START_UNCONFIRMED") ? [turn.workflowRun] : []) ?? [];
  const showWorkflow = workflowEnabled && Boolean(currentSpace || workflowRuns.length);
  const showCsv = csvEnabled && Boolean(currentSpace);
  const space = useWorkbenchSpace(showCsv ? currentSpace?.id : undefined, selected || undefined, running, session);
  const tab = showWorkflow && !showCsv ? "workflow" : tabs[draftKey] ?? (activeTurn?.workflowRun && showWorkflow ? "workflow" : activeTurn?.spaceRun ? "runs" : "files");
  const canRun = space.detail?.role === "owner" || space.detail?.role === "runner";
  const canUseModel = !organization || session.permissions.includes("model.use");
  const fileRun = space.selection.inputIds.length > 0;
  const modelId = view?.modelId ?? (model || models[0]?.reference || PERSONAL_WORKBENCH_FILE_MODEL);
  const hint = fileRun ? !canRun ? "当前空间角色无法运行文件。" : !canUseModel ? "当前组织角色无权使用组织模型。" : !space.version ? "请先选择空间里的运行 Agent。"
    : space.selection.inputIds.some(id => !space.files.some(file => file.id === id)) ? "本轮有文件已不可用。"
    : draft.trim().length > 500 ? "文件任务最多 500 字。" : ""
    : organization ? showWorkflow ? "在右侧选择 Workflow 运行。" : "选择工作区及 CSV 后运行任务。"
      : modelId === PERSONAL_WORKBENCH_FILE_MODEL ? "选择 CSV 开始，或添加个人模型后新建文本对话。" : "";

  async function list(signal: AbortSignal, next?: string) {
    const query = next ? `?${new URLSearchParams({ cursor: next })}` : "";
    const { data } = await requestJson<{ data: { items: WorkbenchSession[]; nextCursor?: string } }>(root + query, { signal }, session);
    if (signal.aborted) return;
    setSessions(items => next ? [...new Map([...items, ...data.items].map(item => [item.id, item])).values()] : data.items);
    setCursor(data.nextCursor);
  }
  useEffect(() => { void run(async signal => {
    const [directory, connections] = await Promise.all([
      requestJson<{ data: AgentSpace[] }>(organization ? "/api/organization-agent-spaces" : "/api/agent-spaces", { signal }, session),
      organization ? undefined : requestJson<{ data: OrganizationModelConnectionsPage }>("/api/organization-model-connections?limit=100", { signal }, session),
      list(signal),
    ]);
    if (!signal.aborted) { setSpaces(directory.data); if (connections) setModels(connections.data.connections); }
  }); }, [refresh]);
  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      await run(async signal => {
        const { data } = await requestJson<{ data: WorkbenchSessionView }>(`${root}/${selected}`, { signal: AbortSignal.any([signal, controller.signal]) }, session);
        if (controller.signal.aborted || signal.aborted) return;
        setLoaded(previous => {
          if (previous?.id !== data.id) return data;
          if (previous.lastSequence > data.lastSequence) return previous;
          const first = data.turns[0]?.ordinal ?? Infinity;
          const older = previous.turns.filter(turn => turn.ordinal < first);
          return older.length ? { ...data, turns: [...older, ...data.turns], history: { ...data.history, nextBefore: previous.history.nextBefore } } : data;
        });
        if (data.turns.at(-1)?.status === "running") timer = setTimeout(() => void load(), 450);
      });
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [selected, refresh]);

  function choose(id: string) {
    selection.current = id;
    setSelected(id); setError("");
    if (id) sessionStorage.setItem(storageKey, id);
    else sessionStorage.removeItem(storageKey);
  }
  function saveDraft(value: string) { setDrafts(previous => ({ ...previous, [draftKey]: value })); }
  function submit() {
    if (hint || !draft.trim()) return;
    void submitTurn(draft, fileRun && space.version ? { spaceRun: { versionId: space.version.versionId, inputIds: space.selection.inputIds } } : {});
  }
  function submitTurn(message: string, task: Pick<WorkbenchMessageInput, "spaceRun" | "workflowRun">) {
    if (busy || running) return Promise.resolve();
    return run(async signal => {
      let target = view;
      if (!target) {
        const { data } = await requestJson<{ data: WorkbenchSessionView }>(root, { ...jsonRequest("POST", {
          title: message.trim().slice(0, 120), modelId, workspaceId: spaceId || null,
        }), signal }, session);
        if (signal.aborted) return;
        target = data;
        space.carrySelection(data.id);
        setDrafts(previous => ({ ...previous, [data.id]: draft }));
        setLoaded(data); choose(data.id);
      }
      const id = target.id;
      const payload = { revision: target.revision, message, ...task };
      const prior = pending.current;
      const turnId = prior?.id === id && prior.input.message === payload.message
        && JSON.stringify(prior.input.spaceRun) === JSON.stringify(payload.spaceRun)
        && JSON.stringify(prior.input.workflowRun) === JSON.stringify(payload.workflowRun) ? prior.input.turnId : crypto.randomUUID();
      const input = turnId === prior?.input.turnId ? prior.input : { ...payload, turnId };
      pending.current = { id, input };
      await requestJson(`${root}/${id}/messages`, { ...jsonRequest("POST", input), signal }, session);
      if (signal.aborted) return;
      pending.current = undefined;
      if (task.workflowRun) setTabs(current => ({ ...current, [id]: "workflow" }));
      else setDrafts(previous => ({ ...previous, [draftKey]: "", [id]: "" }));
      if (task.spaceRun) {
        space.clearFiles(id);
        space.reload();
        setTabs(current => ({ ...current, [id]: "runs" }));
      }
      setRefresh(value => value + 1);
    }, true);
  }

  function loadEarlier() {
    if (!view || view.history.nextBefore === undefined) return;
    void run(async signal => {
      const { data } = await requestJson<{ data: WorkbenchHistoryPage }>(
        `${root}/${view.id}/history?${new URLSearchParams({ before: String(view.history.nextBefore), limit: "10" })}`, { signal }, session);
      if (!signal.aborted && selection.current === view.id) setLoaded(current => current?.id === view.id
        ? { ...current, turns: [...data.items, ...current.turns], history: { totalTurns: current.history.totalTurns, nextBefore: data.nextBefore } }
        : current);
    }, true);
  }

  const messages = view?.turns.flatMap(turn => [{ role: "user" as const, content: turn.message }, ...(turn.reply ? [{ role: "assistant" as const, content: turn.reply }] : [])]) ?? [];
  const actions = <>{showCsv || showWorkflow ? <Button variant="ghost" size="icon" aria-controls={panelId} aria-expanded={open}
    aria-label={open ? "收起 Agent 空间" : "展开 Agent 空间"} onClick={() => setOpen(value => !value)}>
    {open ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
  </Button> : null}</>;
  return <main className="personal-workbench" aria-label={organization ? "组织空间对话" : "个人主对话"}>
    <aside className="personal-conversations" aria-label={organization ? "组织对话目录" : "个人对话目录"}>
      <button disabled={busy || running} onClick={() => choose("")}>新聊天</button>
      <label>对话<select aria-label="对话" value={selected} disabled={busy || running} onChange={event => choose(event.target.value)}>
        <option value="">新聊天</option>{sessions.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
      </select></label>
      {cursor ? <button onClick={() => void run(signal => list(signal, cursor))}>更多对话</button> : null}
      <label>工作区<select aria-label="工作区" value={spaceId} disabled={busy || running || Boolean(selected && !view)} onChange={event => {
        const next = event.target.value;
        if (!view) { setWorkspace(next); return; }
        void run(async signal => {
          const { data } = await requestJson<{ data: WorkbenchSessionView }>(`${root}/${view.id}/workspace`, { ...jsonRequest("PATCH", { revision: view.revision, workspaceId: next || null }), signal }, session);
          if (!signal.aborted && selection.current === data.id) { setLoaded(data); setRefresh(value => value + 1); }
        }, true);
      }}><option value="">无工作区</option>{spaceId && !currentSpace ? <option value={spaceId}>已失去访问权限</option> : null}
        {spaces.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      {!organization && !selected ? <label>主会话模型<select aria-label="主会话模型" value={modelId} onChange={event => setModel(event.target.value)}>
        <option value={PERSONAL_WORKBENCH_FILE_MODEL}>仅 CSV 任务</option>{models.map(item => <option key={item.reference} value={item.reference}>{item.name}</option>)}
      </select></label> : null}
      <button onClick={() => { space.reload(); setRefresh(value => value + 1); }}>刷新</button>
    </aside>
    <ChatSurface agents={[]} selectedAgentId="" onConfig={() => {}} showSidebarTrigger={false} title="Orbit"
      workspaceName={currentSpace?.name} headerActions={actions} sending={running && !activeTurn?.workflowRun} isBusy={running} loading={busy || Boolean(selected && !view)}
      activeSessionId={selected || null} activeSession={view ? { id: view.id, createdAt: view.createdAt, updatedAt: view.updatedAt,
        agent: null, busy: running, rounds: view.history.totalTurns, messageCount: messages.length, messages } : null}
      draft={draft} textareaRef={inputRef} onDraftChange={saveDraft} onSend={async () => submit()} showPromptActions={false}
      onTask={() => {}} onBootstrap={() => setRefresh(value => value + 1)} error={error || null}
      notice={activeTurn?.error?.message || (!fileRun ? hint : "")}
      beforeMessages={view?.history.nextBefore !== undefined ? <Button variant="ghost" size="sm" disabled={busy} onClick={loadEarlier}>加载更早回合</Button> : null}
      sendLabel={fileRun ? "运行任务" : undefined} submitDisabled={Boolean(hint) || space.saving}
      onStop={() => { if (view && activeTurn) void run(async signal => {
        await requestJson(`${root}/${view.id}/turns/${activeTurn.id}/cancel`, { ...jsonRequest("POST", {}), signal }, session);
        if (!signal.aborted) setRefresh(value => value + 1);
      }, true); }}
      inputExtras={fileRun ? <SpacePromptFiles files={space.files} inputIds={space.selection.inputIds} disabled={running || busy} hint={hint} onRemove={space.toggleFile} /> : null}
      spacePanel={showCsv || showWorkflow ? <WorkbenchSpacePanel key={currentSpace?.id} id={panelId} name={currentSpace?.name ?? "Workflow"} space={space}
        sessionId={selected} busy={busy || running} hidden={!open} tab={tab} csv={showCsv}
        onTabChange={value => setTabs(current => ({ ...current, [draftKey]: value }))}
        workflow={showWorkflow ? <SpaceWorkflowRunPanel key={draftKey} space={currentSpace} session={session} onSessionInvalid={onSessionInvalid}
          busy={busy || running} runs={workflowRuns} onStart={(name, workflowRun) => submitTurn(`运行 ${name}`, { workflowRun })} /> : null} /> : null}
    />
  </main>;
}
