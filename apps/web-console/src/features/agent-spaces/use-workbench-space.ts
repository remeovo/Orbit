import { useEffect, useRef, useState } from "react";
import { browserOrganizationContext, type AgentSpaceBinding, type AgentSpaceDetail, type AgentSpaceFile, type BrowserIdentitySession } from "@orbit/runtime-contracts";
import { ApiRequestError, jsonRequest, requestJson } from "../../api/client";
import { getErrorMessage } from "../../lib/errors/error-factory";

type Selection = { versionId?: string; inputIds: string[] };

/** Loads the current space and keeps explicit file authorization scoped to each draft or conversation. */
export function useWorkbenchSpace(workspaceId: string | undefined, sessionId: string | undefined, running: boolean, identity?: BrowserIdentitySession) {
  const organization = identity && identity.scope !== "personal";
  const root = organization ? "/api/organization-agent-spaces" : "/api/agent-spaces";
  const path = workspaceId ? `${root}/${encodeURIComponent(workspaceId)}` : "";
  const scope = `${path}:${sessionId ?? "draft"}`;
  const [loaded, setLoaded] = useState<{ path: string; detail: AgentSpaceDetail }>();
  const [versions, setVersions] = useState<{ path: string; items: AgentSpaceBinding[] }>();
  const [selections, setSelections] = useState<Record<string, Selection>>({});
  const [failure, setFailure] = useState<{ path: string; message: string }>();
  const [saving, setSaving] = useState("");
  const [refresh, setRefresh] = useState(0);
  const mutation = useRef("");
  const selection = selections[scope] ?? { inputIds: [] };
  const detail = loaded?.path === path ? loaded?.detail : undefined;
  const files = detail?.files.filter(file => !file.trashed) ?? [];
  const version = detail?.agents.find(agent => agent.versionId === selection.versionId)
    ?? (detail?.agents.length === 1 ? detail.agents[0] : undefined);
  const available = (versions?.path === path ? versions.items : []).filter(item => !detail?.agents.some(agent => agent.versionId === item.versionId));

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const { data } = await requestJson<{ data: AgentSpaceDetail }>(organization ? `${path}/workbench` : path, { signal: controller.signal }, identity);
        if (controller.signal.aborted) return;
        setLoaded({ path, detail: data });
        if (running || data.runs.some(run => run.status === "running")) timer = setTimeout(() => void load(), 750);
      } catch (cause) {
        if (!controller.signal.aborted) {
          if (identity && cause instanceof ApiRequestError && [401, 403, 404, 409].includes(cause.status)) {
            setLoaded(undefined);
            setVersions(undefined);
          }
          setFailure({ path, message: getErrorMessage(cause) });
        }
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [path, running, refresh, identity]);

  useEffect(() => {
    if (!path || (identity && detail?.role !== "owner")) return;
    const controller = new AbortController();
    void requestJson<{ data: AgentSpaceBinding[] }>(`${path}/available-versions`, { signal: controller.signal }, identity)
      .then(({ data }) => { if (!controller.signal.aborted) setVersions({ path, items: data }); })
      .catch(cause => { if (!controller.signal.aborted) setFailure({ path, message: getErrorMessage(cause) }); });
    return () => controller.abort();
  }, [path, refresh, identity, detail?.role]);

  function updateSelection(update: (current: Selection) => Selection) {
    setSelections(previous => ({ ...previous, [scope]: update(previous[scope] ?? { inputIds: [] }) }));
  }

  async function mutate(action: () => Promise<unknown>) {
    if (mutation.current) return;
    mutation.current = path;
    setSaving(path);
    setFailure(undefined);
    try {
      await action();
      setRefresh(value => value + 1);
    } catch (cause) { setFailure({ path, message: getErrorMessage(cause) }); }
    finally { mutation.current = ""; setSaving(""); }
  }

  return {
    path, detail, files, version, available: identity && detail?.role !== "owner" ? [] : available, selection,
    download: (id: string) => `${path}/files/${encodeURIComponent(id)}${identity ? `?${new URLSearchParams({ organizationContext: browserOrganizationContext(identity) })}` : ""}`,
    saving: Boolean(path) && saving === path, error: failure?.path === path ? failure.message : "",
    reload: () => { setFailure(undefined); setRefresh(value => value + 1); },
    setVersion: (versionId: string) => updateSelection(current => ({ ...current, versionId })),
    toggleFile: (id: string) => updateSelection(current => ({ ...current, inputIds: current.inputIds.includes(id)
      ? current.inputIds.filter(input => input !== id) : current.inputIds.length < 2 ? [...current.inputIds, id] : current.inputIds })),
    carrySelection: (id: string) => setSelections(previous => {
      const { [scope]: current, ...others } = previous;
      return current ? { ...others, [`${path}:${id}`]: current } : previous;
    }),
    clearFiles: (id?: string) => setSelections(previous => {
      const key = `${path}:${id ?? "draft"}`;
      const current = previous[key];
      return current ? { ...previous, [key]: { ...current, inputIds: [] } } : previous;
    }),
    upload: (file: File) => mutate(async () => {
      if (!/\.csv$/i.test(file.name)) throw new Error("表格任务目前支持 .csv 文件。请选择 CSV，或先将表格另存为 CSV。");
      let csv: string;
      try { csv = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()); }
      catch { throw new Error("无法读取文件。请将表格保存为 UTF-8 CSV 后重试。"); }
      const { data } = await requestJson<{ data: AgentSpaceFile }>(`${path}/files`, jsonRequest("POST", { name: file.name, csv }), identity);
      // 自动带入第一份表，后续表由用户明确加入，以保留输入顺序。
      if (detail?.role === "owner") updateSelection(current => current.inputIds.length ? current : { ...current, inputIds: [data.id] });
    }),
    addVersion: (versionId: string) => mutate(async () => {
      await requestJson(`${path}/agents`, jsonRequest("POST", { versionId }), identity);
      updateSelection(current => ({ ...current, versionId }));
    }),
    removeVersion: (id: string) => mutate(async () => {
      await requestJson(`${path}/agents/${encodeURIComponent(id)}`, jsonRequest("DELETE", {}), identity);
      updateSelection(current => current.versionId === id ? { ...current, versionId: undefined } : current);
    }),
    decide: (runId: string, approved: boolean) => mutate(() => requestJson(`${path}/runs/${runId}/decision`, jsonRequest("POST", { approved }), identity)),
    restore: (fileId: string) => mutate(() => requestJson(`${path}/files/${fileId}/restore`, jsonRequest("POST", {}), identity)),
  };
}
