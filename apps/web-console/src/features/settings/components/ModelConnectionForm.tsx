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
  const [name, setName] = useState(connection?.name ?? "");
  const [provider, setProvider] = useState(connection?.provider ?? "");
  const [modelId, setModelId] = useState(connection?.modelId ?? "");
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [tools, setTools] = useState(connection?.supportsTools === undefined ? "unknown" : connection.supportsTools ? "yes" : "no");
  const [supportsImages, setSupportsImages] = useState(connection?.supportsImages ?? false);
  const [contextTokens, setContextTokens] = useState(connection?.contextWindowTokens?.toString() ?? "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const directory = useModelProviders();
  const selected = directory.providers.find((item) => item.id === provider);

  const dirty = name !== (connection?.name ?? "") || provider !== (connection?.provider ?? "") || modelId !== (connection?.modelId ?? "") || baseUrl !== (connection?.baseUrl ?? "") || Boolean(apiKey) || clearApiKey || tools !== (connection?.supportsTools === undefined ? "unknown" : connection.supportsTools ? "yes" : "no") || supportsImages !== (connection?.supportsImages ?? false) || contextTokens !== (connection?.contextWindowTokens?.toString() ?? "");
  useEffect(() => { onStateChange?.({ dirty, saving }); }, [dirty, saving]);
  useEffect(() => { registerSave?.(save); });

  async function save(): Promise<boolean> {
    if (directory.loading || directory.error || !selected || selected.unavailableReason) {
      setError("请先加载供应商目录并选择可用的接入方式。");
      return false;
    }
    if (
      !modelId.trim() ||
      (selected.requiresBaseUrl && !baseUrl.trim())
    ) {
      setError("请填写模型 ID 和当前接入方式要求的完整 API 地址。");
      return false;
    }
    const capacity = contextTokens.trim() ? Number(contextTokens) : undefined;
    if (capacity !== undefined && (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 100_000_000)) {
      setError("上下文容量请输入 1–100000000 的整数；不确定时留空。"); return false;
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
      setError(cause instanceof Error ? cause.message : "模型连接保存失败。");
      return false;
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="model-connection-form" aria-label={connection ? "编辑模型配置" : "添加模型配置"}>
      <fieldset disabled={saving}>
      <ModelProviderSelect providers={directory.providers} value={provider} onChange={value => { setProvider(value); setTools("unknown"); setSupportsImages(false); setContextTokens(""); }} loading={directory.loading} error={directory.error} onRetry={directory.retry} />
      <div className="field">
        <label htmlFor="connection-model">模型 ID</label>
        <Input
          id="connection-model"
          classNames={{ field: "workspace-input-field", input: "" }}
          value={modelId}
          maxLength={160}
          placeholder="填写服务提供的模型 ID"
          onChange={(value) => { setModelId(value); setTools("unknown"); setContextTokens(""); }}
        />
      </div>
      <div className="field">
        <label htmlFor="connection-url">
          API 地址{selected?.requiresBaseUrl ? "（必填）" : "（可选）"}
        </label>
        <Input
          id="connection-url"
          classNames={{ field: "workspace-input-field", input: "" }}
          type="url"
          value={baseUrl}
          placeholder={selected?.requiresBaseUrl ? "填写服务提供的完整 API 地址" : selected?.defaultBaseUrl ? `留空使用 ${selected.defaultBaseUrl}` : "留空使用供应商默认地址"}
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
            connection?.hasApiKey ? "已保存密钥；留空保留，填写则替换" : provider === "openai-compatible"
              ? "输入 API Key；无认证本地服务可留空"
              : "输入服务提供的 API Key"
          }
          onChange={(nextValue) => setApiKey(nextValue)}
        />
        {connection?.hasApiKey ? <Checkbox className="model-key-clear" label="清除已保存的 API Key" checked={clearApiKey} onCheckedChange={(checked) => { setClearApiKey(checked); setApiKey(""); }} /> : null}
        <p className="draft-sub">
          密钥仅保存在本机服务端，不写入 Agent
          或发布版本。保存连接不会调用模型。
        </p>
      </div>
      <div className="field">
        <label htmlFor="connection-name">连接名称（可选）</label>
        <Input
          id="connection-name"
          classNames={{ field: "workspace-input-field", input: "" }}
          value={name}
          maxLength={80}
          placeholder="留空使用模型 ID"
          onChange={(nextValue) => setName(nextValue)}
        />
      </div>
      <details className="model-capability-settings"><summary>模型能力声明（可选）</summary>
        <p className="draft-sub">按模型服务文档填写；不确定时保持未知。声明不代表已测试通过，保存不会调用模型。</p>
        <div className="field"><label htmlFor="connection-tools">工具调用支持</label><WorkspaceSelect id="connection-tools" className="input" value={tools} onValueChange={setTools}><option value="unknown">未知 / 未声明</option><option value="yes">支持工具调用</option><option value="no">不支持工具调用</option></WorkspaceSelect></div>
        <Checkbox label="允许模型读取对话中的图片" checked={supportsImages} onCheckedChange={setSupportsImages} />
        <div className="field"><label htmlFor="connection-context">上下文容量（tokens）</label><input id="connection-context" className="input" type="number" min={1} max={100000000} step={1} value={contextTokens} placeholder="不确定时留空" onChange={event => setContextTokens(event.target.value)} /><p className="draft-sub">配置助手取模型容量与部署预算上限的较小值；低于 8192 时不能用于搭建助手。</p></div>
      </details>
      </fieldset>
      {error ? (
        <p role="alert" className="agent-field-error">
          {error}
        </p>
      ) : null}
      {connection ? <p className="draft-sub">修改会生成新修订。已有 Agent 继续使用原配置，请在 Agent 中选择新修订后保存并试跑。</p> : null}
      <div className="ag-actions">
        <Button
          type="button"
          className="btn btn-primary btn-sm" variant="primary" size="sm"
          disabled={saving || directory.loading || Boolean(directory.error) || !selected || Boolean(selected.unavailableReason)}
          data-action="save-connection"
          onClick={save}
        >
          {saving ? "保存中…" : connection ? "保存修改" : "保存配置"}
        </Button>
        <Button
          type="button"
          className="btn btn-ghost btn-sm" variant="outline" size="sm"
          disabled={saving}
          onClick={onCancel}
        >
          取消
        </Button>
      </div>
    </section>
  );
}
