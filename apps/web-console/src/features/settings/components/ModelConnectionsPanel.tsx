import { WorkspaceDisclosure } from "../../../components/controls/WorkspaceDisclosure";
import { Button } from "../../../components/beui/components/motion/button/base";
import { useEffect, useState } from "react";
import {
  fetchModelConnections,
  testModelConnection,
  deleteModelConnection,
  restoreModelConnection,
  type ModelConnectionCatalog,
  type ModelConnectionSummary,
} from "../../../api/model-connections";
import { ApiRequestError } from "../../../api/client";
import { fetchAgents, type AgentProfile } from "../../../api/index";
import { ModelConnectionDialog } from "./ModelConnectionDialog";
import { modelFormatLabel } from "../lib/model-formats";

/** 管理可复用模型配置，删除隐藏目录项并允许恢复。 */
export function ModelConnectionsPanel({ onOpenAgent, onCatalogChanged }: { onOpenAgent?: (id: string) => void; onCatalogChanged?: () => void } = {}) {
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [testing, setTesting] = useState<string | null>(null);
  const [testNotice, setTestNotice] = useState("");
  const [catalog, setCatalog] = useState<ModelConnectionCatalog | null>(null);
  const [editing, setEditing] = useState<ModelConnectionSummary | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function verifyConnection(connection: ModelConnectionSummary) {
    setTesting(connection.id);
    setError("");
    setTestNotice("");
    try {
      const result = await testModelConnection(connection);
      setTestNotice(`${connection.name}：基础文本生成可用，耗时 ${(result.durationMs / 1000).toFixed(2)} 秒。工具与结构化输出请在 Agent 中试跑。`);
    } catch (cause) {
      setError(cause instanceof ApiRequestError && cause.status === 404
        ? "当前服务尚未提供模型连接测试。你可以在 Agent 配置中试跑。"
        : cause instanceof Error ? cause.message : "连接测试失败。");
    } finally {
      setTesting(null);
    }
  }

  async function refresh() {
    try {
      const [models, profiles] = await Promise.all([fetchModelConnections(), fetchAgents()]);
      setCatalog(models);setAgents(profiles);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "模型目录加载失败。");
    }
  }
  async function changeAvailability(connection: ModelConnectionSummary, restore = false) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const action = restore ? restoreModelConnection : deleteModelConnection;
      await action(connection.id, { reference: connection.reference });
      setDeleting(null);
      onCatalogChanged?.();
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "模型配置操作失败，请重试。");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void refresh();
  }, []);
  return (
    <div className="set-card model-connections-panel">
      <div className="ag-actions">
        <Button
          className="btn btn-primary btn-sm" variant="primary" size="sm"
          type="button"
          disabled={busy}
          onClick={() => setAdding(true)}
        >
          添加模型
        </Button>
        <Button
          className="btn btn-ghost btn-sm" variant="outline" size="sm"
          type="button"
          disabled={busy}
          onClick={() => void refresh()}
        >
          刷新模型
        </Button>
      </div>
      {testNotice ? <p role="status" className="draft-sub">{testNotice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {adding || editing ? (
        <ModelConnectionDialog
          connection={editing ?? undefined}
          onClose={() => { setAdding(false); setEditing(null); }}
          onSaved={() => {
            setAdding(false);
            setEditing(null);
            onCatalogChanged?.();
            void refresh();
          }}
        />
      ) : null}
      {catalog ? (
        <>
          <p className="draft-sub">
            系统默认模型：
            {catalog.defaultModel || "未配置，请在 Agent 中选择连接"}
          </p>
          {catalog.connections.map((connection) => (
            <article className="model-connection-item" key={connection.id}>
              <div className="model-connection-heading">
                <strong>{connection.name}</strong>
                <div className="model-connection-actions">
                  <Button type="button" className="btn btn-ghost btn-sm" disabled={busy || Boolean(testing)} title="发送最多 128 个输出 token 的文本请求，会消耗模型额度" variant="outline" size="sm" onClick={() => void verifyConnection(connection)}>{testing === connection.id ? "测试中…" : "测试连接"}</Button>
                  <Button type="button" disabled={busy} className="btn btn-ghost btn-sm" aria-label={`编辑模型 ${connection.name}`} variant="outline" size="sm" onClick={() => setEditing(connection)}>编辑</Button>
                  <Button type="button" disabled={busy} className="btn btn-ghost btn-sm model-delete-button" aria-label={`删除模型 ${connection.name}`} variant="outline" size="sm" onClick={() => setDeleting(connection.id)}>删除</Button>
                </div>
              </div>
              <span>
                {modelFormatLabel(connection.provider)} · {connection.modelId}
              </span>
              <small>
                {connection.baseUrl || "供应商默认地址"} ·{" "}
                {connection.hasApiKey ? "API Key 已配置" : "未保存 API Key"}
              </small>
              <WorkspaceDisclosure label={<>Agent 草稿引用 · {agents.filter(agent => [connection.reference, ...(connection.previousReferences ?? [])].includes(agent.configuration?.modelId ?? "")).length} 个</>}>
                {agents.filter(agent => [connection.reference, ...(connection.previousReferences ?? [])].includes(agent.configuration?.modelId ?? "")).map(agent => <div className="model-agent-reference" key={agent.id}><span>{agent.name} · {agent.configuration?.modelId === connection.reference ? "当前修订" : "历史修订 · 可更新"}</span>{onOpenAgent ? <Button variant="ghost" size="sm" type="button" className="btn btn-ghost btn-sm" onClick={() => onOpenAgent(agent.id)}>打开配置</Button> : null}</div>)}
                <p className="draft-sub">编辑只创建新修订，不会自动更新草稿或已发布版本。打开 Agent 后可主动选择最新配置。</p>
              </WorkspaceDisclosure>
              {deleting === connection.id ? (
                <div className="model-delete-confirm" role="group" aria-label={`确认删除 ${connection.name}`}>
                  <p>删除「{connection.name}」后，它将从可选模型中移除。已绑定的 Agent 和发布版本仍可使用，凭据保留，可在下方恢复。</p>
                  <div className="model-connection-actions">
                    <Button type="button" disabled={busy} className="btn btn-ghost btn-sm" variant="outline" size="sm" onClick={() => setDeleting(null)}>取消</Button>
                    <Button type="button" disabled={busy} className="btn btn-ghost btn-sm model-delete-button" variant="outline" size="sm" onClick={() => changeAvailability(connection)}>{busy ? "处理中…" : "确认删除"}</Button>
                  </div>
                </div>
              ) : null}
            </article>
          ))}
          {!catalog.connections.length ? (
            <p className="draft-sub">
              还没有模型配置。添加后可在多个 Agent 中复用。
            </p>
          ) : (
            <p className="draft-sub">
              「测试连接」会发送一条小型文本请求并消耗额度。点击「编辑」可修改接入方式、模型、API 地址与密钥。修改后在 Agent 中选择新修订；已发布版本继续使用原配置。
            </p>
          )}
          {catalog.deletedConnections?.length ? (
            <WorkspaceDisclosure className="model-deleted-list" label={`已删除配置（${catalog.deletedConnections.length}）`}>
              <p className="draft-sub">保留已有 Agent 的绑定与凭据，恢复后可重新选择。</p>
              {catalog.deletedConnections.map((connection) => (
                <article className="model-connection-item" key={connection.id}>
                  <div className="model-connection-heading">
                    <strong>{connection.name}</strong>
                    <Button type="button" disabled={busy} className="btn btn-ghost btn-sm" variant="outline" size="sm" aria-label={`恢复模型 ${connection.name}`} onClick={() => changeAvailability(connection, true)}>恢复</Button>
                  </div>
                  <span>{modelFormatLabel(connection.provider)} · {connection.modelId}</span>
                </article>
              ))}
            </WorkspaceDisclosure>
          ) : null}
          {catalog.configuredModels.length ? (
            <p className="draft-sub">
              部署配置的模型：{catalog.configuredModels.join("、")}
            </p>
          ) : null}
        </>
      ) : !error ? (
        <p role="status">加载模型配置…</p>
      ) : null}
    </div>
  );
}
