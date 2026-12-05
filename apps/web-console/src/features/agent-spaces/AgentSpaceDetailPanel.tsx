import { useEffect, useRef, useState } from "react";
import { AGENT_SPACE_CSV_BYTES, browserOrganizationContext, type AgentSpace, type AgentSpaceBinding, type AgentSpaceDetail, type BrowserIdentitySession } from "@orbit/runtime-contracts";
import { ApiRequestError } from "../../api/client";
import { useTenantTask } from "../tenant-skills/use-tenant-task";
import { organizationAgentApi } from "../tenant-skills/agents-api";
import { agentSpaceApi } from "./agent-spaces-api";

const runStatus = { running: "运行中", succeeded: "已完成", waiting: "待确认删除", failed: "失败" } as const;

/** 文件区与运行表显示每份产物对应的发布版本和输入。 */
export function AgentSpaceDetailPanel({ id, session, onSessionInvalid, onSpaceChange }: {
  id: string;
  session: BrowserIdentitySession;
  onSessionInvalid: () => void;
  onSpaceChange: (id: string, space?: AgentSpace) => void;
}) {
  const { run, error, busy } = useTenantTask(onSessionInvalid);
  const api = agentSpaceApi(id, session);
  const [detail, setDetail] = useState<AgentSpaceDetail>();
  const [versions, setVersions] = useState<AgentSpaceBinding[]>([]);
  const [agent, setAgent] = useState("");
  const [confirmRun, setConfirmRun] = useState("");
  const lastSubmission = useRef<{ fields: string; requestId: string }>();
  const refresh = async (signal: AbortSignal) => {
    try {
      const { data } = await api.detail(signal);
      if (signal.aborted) return;
      setDetail(data);
      onSpaceChange(id, { id: data.id, name: data.name, role: data.role });
    } catch (reason) {
      if (!signal.aborted && reason instanceof ApiRequestError && reason.code === "SPACE_NOT_FOUND") {
        setDetail(undefined);
        onSpaceChange(id);
        return;
      }
      throw reason;
    }
  };
  useEffect(() => { void run(refresh); }, []);
  const running = detail?.runs.some(item => item.status === "running");
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => void run(refresh), 1500);
    return () => window.clearInterval(timer);
  }, [running]);
  const owner = detail?.role === "owner";
  useEffect(() => {
    if (!owner) return;
    void run(async signal => {
      const agentApi = organizationAgentApi(session, signal);
      const agents = await agentApi.list();
      const selected = await Promise.all(agents.map(async value => (await agentApi.versions(value.id)).map(version =>
        ({ versionId: version.id, name: version.name, version: version.version }))));
      if (!signal.aborted) setVersions(selected.flat());
    });
  }, [owner]);
  const write = (path: string, body: unknown, method?: string) => void run(async signal => {
    await api.mutate(path, body, signal, method);
    await refresh(signal);
  }, true);
  const file = (fileId: string) => detail?.files.find(value => value.id === fileId)?.name ?? fileId;
  if (!detail) return <section className="tenant-card">{error ? <p role="alert">{error}</p> : <p role="status">正在加载空间…</p>}</section>;
  const files = detail.files.filter(item => !item.trashed);
  const confirm = detail.runs.find(item => item.id === confirmRun && item.status === "waiting");
  return <>
    <header className="space-heading"><h1>{detail.name}</h1><button onClick={() => void run(refresh)}>刷新</button></header>
    {error ? <p role="alert" className="tenant-error">{error}</p> : null}
    <div className="space-workbench">
      <section className="tenant-card"><h2>文件</h2>
        {owner || detail.role === "editor" ? <label>上传 CSV<input type="file" accept=".csv,text/csv" disabled={busy} onChange={event => {
          const input = event.currentTarget;
          const selected = input.files?.[0]; input.value = ""; if (!selected) return;
          void run(async signal => {
            if (selected.size > AGENT_SPACE_CSV_BYTES) throw new Error("CSV 超过 128 KiB。");
            const csv = new TextDecoder("utf-8", { fatal: true }).decode(await selected.arrayBuffer());
            await api.mutate("/files", { name: selected.name, csv }, signal);
            await refresh(signal);
          }, true);
        }} /></label> : null}
        <ul className="space-rows">{files.map(item => <li key={item.id}><span>{item.name}<small>{item.runId ? "运行产物" : "上传"} · {item.size} B</small></span>
          <a href={api.download(item.id, browserOrganizationContext(session))} download>下载</a></li>)}</ul>
        {!files.length ? <p>空间里还没有活跃文件。</p> : null}
      </section>
      <section className="tenant-card"><h2>空间 Agent</h2>
        {owner ? <form className="space-inline" onSubmit={event => {
          event.preventDefault(); const versionId = new FormData(event.currentTarget).get("versionId"); write("/agents", { versionId });
        }}><label>加入发布版本<select name="versionId" required defaultValue="">
          <option value="">选择 Agent 与版本</option>{versions.filter(value => !detail.agents.some(bound => bound.versionId === value.versionId)).map(value =>
            <option key={value.versionId} value={value.versionId}>{value.name} · v{value.version}</option>)}
        </select></label><button disabled={busy}>加入空间</button></form> : null}
        <ul className="space-rows">{detail.agents.map(value => <li key={value.versionId}>{value.name} · v{value.version}
          {owner ? <button disabled={busy} onClick={() => write("/agents/" + value.versionId, {}, "DELETE")}>移出空间</button> : null}</li>)}</ul>
        {!detail.agents.length ? <p>发布一个 Agent 后即可将它加入空间。</p> : null}
      </section>
    </div>
    {(owner || detail.role === "runner") && !!detail.agents.length && !!files.length ? <form className="tenant-card" onSubmit={event => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      const current = values.get("current"), previous = values.get("previous");
      const command = { versionId: agent, task: values.get("task"), inputIds: previous ? [current, previous] : [current] };
      const fields = JSON.stringify(command);
      const requestId = lastSubmission.current?.fields === fields ? lastSubmission.current.requestId : crypto.randomUUID();
      lastSubmission.current = { fields, requestId };
      void run(async signal => {
        await api.mutate("/runs", { ...command, requestId }, signal);
        lastSubmission.current = undefined;
        await refresh(signal);
      }, true);
    }}><h2>运行 Agent</h2>
      <div className="space-inputs">
        <label>Agent<select aria-label="运行 Agent 版本" required value={agent} onChange={event => setAgent(event.target.value)}><option value="">请选择</option>
          {detail.agents.map(value => <option key={value.versionId} value={value.versionId}>{value.name} · v{value.version}</option>)}</select></label>
        <label>本期 CSV<select aria-label="本期 CSV" name="current" required defaultValue=""><option value="">请选择</option>
          {files.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>上期 CSV<select aria-label="上期 CSV" name="previous" defaultValue=""><option value="">可选</option>
          {files.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      </div>
      <label>任务<textarea name="task" required maxLength={500} placeholder="例如，按地区汇总销售额并计算环比。" /></label>
      <button className="tenant-primary" disabled={busy || running}>运行</button>
    </form> : null}
    <section className="tenant-card"><h2>运行记录</h2>
      {!detail.runs.length ? <p>启动 Agent 后，记录会显示在这里。</p> : null}
      {detail.runs.map(item => <details key={item.id}><summary>{runStatus[item.status]} · {detail.agents.find(value => value.versionId === item.versionId)?.name ?? item.versionId}</summary>
        <p>发起人 {item.subject} · {item.id.slice(0, 8)}</p><p>输入 {item.inputIds.map(file).join("、")}</p>
        {item.outputId ? <p>产物 {file(item.outputId)}</p> : null}
        {item.error ? <p className="tenant-error">{item.error}</p> : null}
        {item.status === "waiting" && item.deleteId ? <p>申请将 {file(item.deleteId)} 移到回收站。</p> : null}
        {owner && item.status === "waiting" ? <button onClick={() => setConfirmRun(item.id)}>查看删除申请</button> : null}
      </details>)}
    </section>
    {confirm?.deleteId ? <dialog open className="space-decision" aria-labelledby="delete-title">
      <h2 id="delete-title">确认移动到回收站</h2><p>{file(confirm.deleteId)}</p>
      <div className="tenant-actions"><button onClick={() => setConfirmRun("")}>稍后处理</button>
        <button disabled={busy} onClick={() => { write("/runs/" + confirm.id + "/decision", { approved: false }); setConfirmRun(""); }}>拒绝</button>
        <button disabled={busy} onClick={() => { write("/runs/" + confirm.id + "/decision", { approved: true }); setConfirmRun(""); }}>移到回收站</button></div>
    </dialog> : null}
    {owner ? <section className="tenant-card"><h2>协作者</h2>
      <form className="space-inline" onSubmit={event => {
        event.preventDefault(); const data = new FormData(event.currentTarget);
        write("/members", { subject: data.get("subject"), role: data.get("role") });
      }}><label>账号 ID<input name="subject" required maxLength={200} /></label>
        <label>角色<select aria-label="角色" name="role"><option value="viewer">Viewer · 查看和下载</option><option value="editor">Editor · 上传</option><option value="runner">Runner · 运行</option></select></label>
        <button disabled={busy}>保存成员权限</button>
      </form>
      <ul className="space-rows">{detail.members.map(item => <li key={item.subject}>{item.subject} · {item.role}
        <button disabled={busy} onClick={() => write("/members", { subject: item.subject, role: null })}>移除</button></li>)}</ul>
      <h2>回收站</h2><ul className="space-rows">{detail.files.filter(item => item.trashed).map(item => <li key={item.id}>{item.name}
        <button disabled={busy} onClick={() => write("/files/" + item.id + "/restore", {})}>恢复</button></li>)}</ul>
      {!detail.files.some(item => item.trashed) ? <p>回收站为空。</p> : null}
    </section> : null}
  </>;
}
