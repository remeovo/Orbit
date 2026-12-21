import { useEffect, useState } from "react";
import type { BrowserIdentitySession, OrganizationModelConnection, OrganizationModelConnectionsPage } from "@orbit/runtime-contracts";
import { jsonRequest, requestJson } from "../../api/client";
import { useTenantTask } from "../tenant-skills/use-tenant-task";

const path = "/api/organization-model-connections";

/** 个人模型连接表单只在提交时传送密钥，目录读取不接收密钥。 */
export function PersonalModels({ session, onSessionInvalid }: { session: BrowserIdentitySession; onSessionInvalid: () => void }) {
  const { run, error, busy } = useTenantTask(onSessionInvalid);
  const [connections, setConnections] = useState<OrganizationModelConnection[]>([]);
  const [edit, setEdit] = useState<OrganizationModelConnection>();
  const [provider, setProvider] = useState("openai");
  const load = async (signal: AbortSignal) => {
    const page = await requestJson<{ data: OrganizationModelConnectionsPage }>(path + "?limit=100", { signal }, session);
    if (!signal.aborted) setConnections(page.data.connections);
  };
  useEffect(() => { void run(load); }, []);
  return <main className="tenant-layout">
    <aside><h1>模型连接</h1>
      <button onClick={() => { setEdit(undefined); setProvider("openai"); }}>添加模型连接</button>
      {connections.map(item => <button key={item.id} aria-pressed={edit?.id === item.id} onClick={() => { setEdit(item); setProvider(item.provider); }}>
        {item.name}<span className="tenant-skill-row">{item.provider} · {item.modelId}</span>
      </button>)}
    </aside>
    <div>{error ? <p role="alert" className="tenant-error">{error}</p> : null}
      <form key={edit?.reference ?? "create"} className="tenant-card" onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        const baseUrl = String(data.get("baseUrl") ?? "").trim();
        const apiKey = String(data.get("apiKey") ?? "");
        void run(async signal => {
          await requestJson(edit ? path + "/" + edit.id : path, {
            ...jsonRequest(edit ? "PATCH" : "POST", {
              name: data.get("name"), modelId: data.get("modelId"), provider, apiKey,
              ...(baseUrl ? { baseUrl } : {}), ...(edit ? { expectedRevision: edit.revision } : {}),
            }), signal,
          }, session);
          form.reset(); setEdit(undefined); setProvider("openai"); await load(signal);
        }, true);
      }}>
        <h2>{edit ? "更新模型连接" : "添加模型连接"}</h2>
        <fieldset disabled={busy}>
          <label>连接名称<input name="name" required maxLength={80} defaultValue={edit?.name} /></label>
          <label>供应商 <select name="provider" value={provider} onChange={e => setProvider(e.target.value)}>
            <option value="openai">OpenAI</option><option value="anthropic">Anthropic</option>
            <option value="google">Google</option><option value="deepseek">DeepSeek</option>
            <option value="openai-compatible">OpenAI 兼容</option>
          </select></label>
          <label>模型 ID<input name="modelId" required maxLength={160} defaultValue={edit?.modelId} /></label>
          <label>HTTPS 接口地址<input name="baseUrl" type="url" defaultValue={edit?.baseUrl} required={provider === "openai-compatible"} /></label>
          <label>API Key<input name="apiKey" type="password" required autoComplete="new-password" /></label>
          <button className="tenant-primary">保存模型连接</button>
        </fieldset>
      </form>
    </div>
  </main>;
}
