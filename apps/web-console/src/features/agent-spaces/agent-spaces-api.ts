import type { AgentSpaceDetail, BrowserIdentitySession } from "@orbit/runtime-contracts";
import { jsonRequest, requestJson } from "../../api/client";

const root = "/api/agent-spaces";

/** 作用域绑定的空间 API，所有操作都由服务端复查角色。 */
export function agentSpaceApi(id: string, session: BrowserIdentitySession) {
  const path = root + "/" + encodeURIComponent(id);
  return {
    detail: (signal: AbortSignal) => requestJson<{ data: AgentSpaceDetail }>(path, { signal }, session),
    mutate: (suffix: string, body: unknown, signal: AbortSignal, method = "POST") =>
      requestJson(path + suffix, { ...jsonRequest(method, body), signal }, session),
    download: (fileId: string, context: string) => path + "/files/" + encodeURIComponent(fileId) + "?organizationContext=" + encodeURIComponent(context),
  };
}
