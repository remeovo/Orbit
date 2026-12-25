import { useMessages } from "../../../components/beui/lib/i18n";
import { modelMessages } from "../lib/model-messages";
import { WorkspaceSelect } from "../../../components/controls/WorkspaceSelect";
import { Checkbox } from "../../../components/beui/components/motion/checkbox";
import { Input } from "../../../components/beui/components/motion/input";
import { Button } from "../../../components/beui/components/motion/button/base";
import { useEffect, useState } from "react";
import { useModelProviders } from "../hooks/use-model-providers";
import { ModelProviderSelect } from "./ModelProviderSelect";
import {
  createModelConnection,
  updateModelConnection,
  type ModelConnectionSummary,
} from "../../../api/model-connections";

/** 设置页和 Agent 页面复用的连接表单，成功保存后立即清除内存中的密钥输入。 */
export function ModelConnectionForm({
  onSaved,
  onCancel,
  connection,
  onStateChange, registerSave,
}: {
  connection?: ModelConnectionSummary;
  onStateChange?: (state: { dirty: boolean; saving: boolean }) => void;
  registerSave?: (save: () => Promise<boolean>) => void;
  onSaved: (connection: ModelConnectionSummary) => void;
  onCancel: () => void;
}) {
  const t = useMessages("modelConnections", modelMessages);
  const [name, setName] = useState(connection?.name ?? "");
  const [provider, setProvider] = useState(connection?.provider ?? "");
  const [modelId, setModelId] = useState(connection?.modelId ?? "");
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [tools, setTools] = useState(connection?.supportsTools === undefined ? "unknown" : connection.supportsTools ? "yes" : "no");
  const [supportsImages, setSupportsImages] = useState(connection?.supportsImages ?? false);
  const [contextTokens, setContextTokens] = useState(connection?.contextWindowTokens?.toString() ?? "");
  const [error, setError] = useState<{ key: keyof typeof modelMessages } | string>("");
  const [saving, setSaving] = useState(false);

  const directory = useModelProviders();
  const selected = directory.providers.find((item) => item.id === provider);

  const dirty = name !== (connection?.name ?? "") || provider !== (connection?.provider ?? "") || modelId !== (connection?.modelId ?? "") || baseUrl !== (connection?.baseUrl ?? "") || Boolean(apiKey) || clearApiKey || tools !== (connection?.supportsTools === undefined ? "unknown" : connection.supportsTools ? "yes" : "no") || supportsImages !== (connection?.supportsImages ?? false) || contextTokens !== (connection?.contextWindowTokens?.toString() ?? "");
  useEffect(() => { onStateChange?.({ dirty, saving }); }, [dirty, saving]);
  useEffect(() => { registerSave?.(save); });

  async function save(): Promise<boolean> {
    if (directory.loading || directory.error || !selected || selected.unavailableReason) {
      setError({ key: "providerRequired" });
      return false;
    }
    if (
      !modelId.trim() ||
      (selected.requiresBaseUrl && !baseUrl.trim())
    ) {
      setError({ key: "modelOrUrlRequired" });
      return false;
    }
    const capacity = contextTokens.trim() ? Number(contextTokens) : undefined;
    if (capacity !== undefined && (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 100_000_000)) {
      setError({ key: "invalidContext" }); return false;
    }
    setSaving(true);
    setError("");
    try {
      const input = {
        name: name.trim() || modelId.trim(),
        provider,
        modelId: modelId.trim(),
        baseUrl: baseUrl.trim() || undefined,
        apiKey: apiKey.trim() || undefined,
        ...(supportsImages ? { supportsImages } : {}),
        ...(tools !== "unknown" ? { supportsTools: tools === "yes" } : {}),
        ...(capacity !== undefined ? { contextWindowTokens: capacity } : {}),
      };
      const saved = connection
        ? await updateModelConnection(connection.id, { ...input, reference: connection.reference, clearApiKey })
        : await createModelConnection(input);
      setApiKey("");
      onSaved(saved);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : { key: "saveFailed" });
      return false;
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="model-connection-form" aria-label={connection ? t("editTitle") : t("addTitle")}>
      <fieldset disabled={saving}>
      <ModelProviderSelect providers={directory.providers} value={provider} onChange={value => { setProvider(value); setTools("unknown"); setSupportsImages(false); setContextTokens(""); }} loading={directory.loading} error={directory.error} onRetry={directory.retry} />
      <div className="field">
        <label htmlFor="connection-model">{t("modelId")}</label>
        <Input
          id="connection-model"
          classNames={{ field: "workspace-input-field", input: "" }}
          value={modelId}
          maxLength={160}
          placeholder={t("modelIdPlaceholder")}
          onChange={(value) => { setModelId(value); setTools("unknown"); setContextTokens(""); }}
        />
      </div>
      <div className="field">
        <label htmlFor="connection-url">
          {t(selected?.requiresBaseUrl ? "urlRequired" : "urlOptional")}
        </label>
        <Input
          id="connection-url"
          classNames={{ field: "workspace-input-field", input: "" }}
          type="url"
          value={baseUrl}
          placeholder={selected?.requiresBaseUrl ? t("urlPlaceholder") : selected?.defaultBaseUrl ? t("defaultUrlPlaceholder", { url: selected.defaultBaseUrl }) : t("optionalUrlPlaceholder")}
          onChange={(nextValue) => setBaseUrl(nextValue)}
        />
      </div>
      <div className="field">
        <label htmlFor="connection-key">API Key</label>
        <Input
          id="connection-key"
          classNames={{ field: "workspace-input-field", input: "" }}
          type="password"
          autoComplete="new-password"
          value={apiKey}
          disabled={clearApiKey}
          placeholder={
            connection?.hasApiKey ? t("savedKeyPlaceholder") : provider === "openai-compatible"
              ? t("compatibleKeyPlaceholder")
              : t("keyPlaceholder")
          }
          onChange={(nextValue) => setApiKey(nextValue)}
        />
        {connection?.hasApiKey ? <Checkbox className="model-key-clear" label={t("clearKey")} checked={clearApiKey} onCheckedChange={(checked) => { setClearApiKey(checked); setApiKey(""); }} /> : null}
        <p className="draft-sub">
          {t("keyHelp")}
        </p>
      </div>
      <div className="field">
        <label htmlFor="connection-name">{t("name")}</label>
        <Input
          id="connection-name"
          classNames={{ field: "workspace-input-field", input: "" }}
          value={name}
          maxLength={80}
          placeholder={t("namePlaceholder")}
          onChange={(nextValue) => setName(nextValue)}
        />
      </div>
      <details className="model-capability-settings"><summary>{t("capabilities")}</summary>
        <p className="draft-sub">{t("capabilitiesHelp")}</p>
        <div className="field"><label htmlFor="connection-tools">{t("tools")}</label><WorkspaceSelect id="connection-tools" className="input" value={tools} onValueChange={setTools}><option value="unknown">{t("toolsUnknown")}</option><option value="yes">{t("toolsYes")}</option><option value="no">{t("toolsNo")}</option></WorkspaceSelect></div>
        <Checkbox label={t("images")} checked={supportsImages} onCheckedChange={setSupportsImages} />
        <div className="field"><label htmlFor="connection-context">{t("context")}</label><input id="connection-context" className="input" type="number" min={1} max={100000000} step={1} value={contextTokens} placeholder={t("contextPlaceholder")} onChange={event => setContextTokens(event.target.value)} /><p className="draft-sub">{t("contextHelp")}</p></div>
      </details>
      </fieldset>
      {error ? (
        <p role="alert" className="agent-field-error">
          {typeof error === "string" ? error : t(error.key)}
        </p>
      ) : null}
      {connection ? <p className="draft-sub">{t("editHelp")}</p> : null}
      <div className="ag-actions">
        <Button
          type="button"
          className="btn btn-primary btn-sm" variant="primary" size="sm"
          disabled={saving || directory.loading || Boolean(directory.error) || !selected || Boolean(selected.unavailableReason)}
          data-action="save-connection"
          onClick={save}
        >
          {t(saving ? "saving" : connection ? "saveChanges" : "save")}
        </Button>
        <Button
          type="button"
          className="btn btn-ghost btn-sm" variant="outline" size="sm"
          disabled={saving}
          onClick={onCancel}
        >
          {t("cancel")}
        </Button>
      </div>
    </section>
  );
}
