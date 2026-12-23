import { useMessages } from "../../../components/beui/lib/i18n";
import { modelMessages } from "../lib/model-messages";
import { Input } from "../../../components/beui/components/motion/input";
import { WorkspaceSelect } from "../../../components/controls/WorkspaceSelect";
import { Button } from "../../../components/beui/components/motion/button/base";
import { useState } from "react";
import type { ModelProviderSummary } from "../../../api/model-connections";

/** 搜索框架供应商；搜索不更改当前配置，通用兼容服务始终位于最后。 */
export function ModelProviderSelect({ providers, value, onChange, loading, error, onRetry }: {
  providers: ModelProviderSummary[];
  value: string;
  onChange: (value: string) => void;
  loading: boolean;
  error: string;
  onRetry: () => void;
}) {
  const t = useMessages("modelConnections", modelMessages);
  const [query, setQuery] = useState("");
  const current = providers.find((provider) => provider.id === value);
  const search = query.trim().toLowerCase();
  const matches = providers.filter((provider) => provider.id !== "openai-compatible" && `${provider.name} ${provider.id}`.toLowerCase().includes(search));
  const visible = providers.filter((provider) => matches.includes(provider) || provider.id === value || provider.id === "openai-compatible");
  return (
    <div className="field model-provider-select">
      <label htmlFor="connection-provider-search">{t("provider")}</label>
      <Input id="connection-provider-search" classNames={{ field: "workspace-input-field", input: "" }} type="search" autoFocus placeholder={t("providerSearch")} value={query} disabled={loading || Boolean(error)} onChange={(nextValue) => setQuery(nextValue)} />
      <label className="sr-only" htmlFor="connection-format">{t("providerSelect")}</label>
      <WorkspaceSelect id="connection-format" className="input" value={value} disabled={loading || Boolean(error)} aria-describedby="connection-provider-hint" onValueChange={(nextValue) => onChange(nextValue)}>
        <option value="">{t(loading ? "providerLoading" : "providerChoose")}</option>
        {value && !current ? <option value={value}>{t("previousProvider", { provider: value })}</option> : null}
        {visible.map((provider) => {
          const label = provider.id === "openai-compatible" ? t("compatibleProvider") : t("availableProvider", { provider: provider.name, id: provider.id });
          return <option key={provider.id} value={provider.id} disabled={Boolean(provider.unavailableReason)}>{provider.unavailableReason ? t("unavailableProvider", { provider: label }) : label}</option>;
        })}
      </WorkspaceSelect>
      {error ? <div role="alert"><p>{t("providerFailed", { error })}</p><Button type="button" className="btn btn-ghost btn-sm" variant="outline" size="sm" onClick={onRetry}>{t("retryProviders")}</Button></div> : null}
      {search && !matches.length && !loading && !error ? <p role="status" className="draft-sub">{t("noProviders")}</p> : null}
      <p id="connection-provider-hint" className="draft-sub">
        {current?.unavailableReason === modelMessages.gatewayUnavailable ? t("gatewayUnavailable") : current?.unavailableReason || (value && !current && !loading && !error
          ? t("previousProviderHelp")
          : value === "openai-compatible"
            ? t("compatibleProviderHelp")
            : current?.requiresBaseUrl
              ? t("requiredUrlHelp")
              : t("providerHelp"))}
      </p>
    </div>
  );
}
