import { useMessages } from "../../../components/beui/lib/i18n";
import { modelMessages } from "../lib/model-messages";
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

/** 管理可复用模型配置，删除隐藏目录项并允许恢复。 */
export function ModelConnectionsPanel({ onOpenAgent, onCatalogChanged }: { onOpenAgent?: (id: string) => void; onCatalogChanged?: () => void } = {}) {
  const t = useMessages("modelConnections", modelMessages);
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [testing, setTesting] = useState<string | null>(null);
  const [testNotice, setTestNotice] = useState<{ name: string; seconds: string }>();
  const [catalog, setCatalog] = useState<ModelConnectionCatalog | null>(null);
  const [editing, setEditing] = useState<ModelConnectionSummary | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<{ key: keyof typeof modelMessages } | string>("");
  const [deleting, setDeleting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function verifyConnection(connection: ModelConnectionSummary) {
    setTesting(connection.id);
    setError("");
    setTestNotice(undefined);
    try {
      const result = await testModelConnection(connection);
      setTestNotice({ name: connection.name, seconds: (result.durationMs / 1000).toFixed(2) });
    } catch (cause) {
      if (cause instanceof ApiRequestError) {
        switch (cause.code) {
          case "MODEL_CONNECTION_TEST_FAILED": setError({ key: "testProviderFailed" }); return;
          case "MODEL_CONNECTION_TEST_TIMEOUT": setError({ key: "testTimeout" }); return;
          case "MODEL_CONNECTION_CONFLICT": setError({ key: "testConflict" }); return;
          case "MODEL_CONNECTION_BUSY": setError({ key: "testBusy" }); return;
        }
        if (cause.status === 404) { setError({ key: "testUnavailable" }); return; }
      }
      setError(cause instanceof Error ? cause.message : { key: "testFailed" });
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
      setError(cause instanceof Error ? cause.message : { key: "loadFailed" });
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
      setError(cause instanceof Error ? cause.message : { key: "actionFailed" });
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
          {t("add")}
        </Button>
        <Button
          className="btn btn-ghost btn-sm" variant="outline" size="sm"
          type="button"
          disabled={busy}
          onClick={() => void refresh()}
        >
          {t("refresh")}
        </Button>
      </div>
      {testNotice ? <p role="status" className="draft-sub">{t("testSuccess", testNotice)}</p> : null}
      {error ? <p role="alert">{typeof error === "string" ? error : t(error.key)}</p> : null}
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
            {t("defaultModel", { model: catalog.defaultModel || t("noDefaultModel") })}
          </p>
          {catalog.connections.map((connection) => {
            const references = [connection.reference, ...(connection.previousReferences ?? [])];
            const linkedAgents = agents.filter(agent => references.includes(agent.configuration?.modelId ?? ""));
            return <article className="model-connection-item" key={connection.id}>
              <div className="model-connection-heading">
                <strong>{connection.name}</strong>
                <div className="model-connection-actions">
                  <Button type="button" className="btn btn-ghost btn-sm" disabled={busy || Boolean(testing)} title={t("testTitle")} variant="outline" size="sm" onClick={() => void verifyConnection(connection)}>{t(testing === connection.id ? "testing" : "test")}</Button>
                  <Button type="button" disabled={busy} className="btn btn-ghost btn-sm" aria-label={t("editNamed", { name: connection.name })} variant="outline" size="sm" onClick={() => setEditing(connection)}>{t("edit")}</Button>
                  <Button type="button" disabled={busy} className="btn btn-ghost btn-sm model-delete-button" aria-label={t("deleteNamed", { name: connection.name })} variant="outline" size="sm" onClick={() => setDeleting(connection.id)}>{t("delete")}</Button>
                </div>
              </div>
              <span>
                {connection.provider === "openai-compatible" ? t("compatibleProvider") : connection.provider} · {connection.modelId}
              </span>
              <small>
                {connection.baseUrl || t("providerDefault")} ·{" "}
                {t(connection.hasApiKey ? "keyConfigured" : "noKey")}
              </small>
              <WorkspaceDisclosure label={t("draftReferences", { count: linkedAgents.length })}>
                {linkedAgents.map(agent => <div className="model-agent-reference" key={agent.id}><span>{agent.name} · {t(agent.configuration?.modelId === connection.reference ? "currentRevision" : "oldRevision")}</span>{onOpenAgent ? <Button variant="ghost" size="sm" type="button" className="btn btn-ghost btn-sm" onClick={() => onOpenAgent(agent.id)}>{t("openAgent")}</Button> : null}</div>)}
                <p className="draft-sub">{t("referencesHelp")}</p>
              </WorkspaceDisclosure>
              {deleting === connection.id ? (
                <div className="model-delete-confirm" role="group" aria-label={t("confirmDeleteNamed", { name: connection.name })}>
                  <p>{t("deleteHelp", { name: connection.name })}</p>
                  <div className="model-connection-actions">
                    <Button type="button" disabled={busy} className="btn btn-ghost btn-sm" variant="outline" size="sm" onClick={() => setDeleting(null)}>{t("cancel")}</Button>
                    <Button type="button" disabled={busy} className="btn btn-ghost btn-sm model-delete-button" variant="outline" size="sm" onClick={() => changeAvailability(connection)}>{t(busy ? "working" : "confirmDelete")}</Button>
                  </div>
                </div>
              ) : null}
            </article>;
          })}
          {!catalog.connections.length ? (
            <p className="draft-sub">
              {t("empty")}
            </p>
          ) : (
            <p className="draft-sub">
              {t("connectionHelp")}
            </p>
          )}
          {catalog.deletedConnections?.length ? (
            <WorkspaceDisclosure className="model-deleted-list" label={t("deleted", { count: catalog.deletedConnections.length })}>
              <p className="draft-sub">{t("deletedHelp")}</p>
              {catalog.deletedConnections.map((connection) => (
                <article className="model-connection-item" key={connection.id}>
                  <div className="model-connection-heading">
                    <strong>{connection.name}</strong>
                    <Button type="button" disabled={busy} className="btn btn-ghost btn-sm" variant="outline" size="sm" aria-label={t("restoreNamed", { name: connection.name })} onClick={() => changeAvailability(connection, true)}>{t("restore")}</Button>
                  </div>
                  <span>{connection.provider === "openai-compatible" ? t("compatibleProvider") : connection.provider} · {connection.modelId}</span>
                </article>
              ))}
            </WorkspaceDisclosure>
          ) : null}
          {catalog.configuredModels.length ? (
            <p className="draft-sub">
              {t("configured", { models: catalog.configuredModels.join(t("modelSeparator")) })}
            </p>
          ) : null}
        </>
      ) : !error ? (
        <p role="status">{t("loading")}</p>
      ) : null}
    </div>
  );
}
