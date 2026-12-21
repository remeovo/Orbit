import { OpenBaoModelClient, organizationModelSecretPrefix, type OpenBaoModelOptions } from "@orbit/service-auth/openbao";
import type { OrganizationModelCredential } from "@orbit/runtime-contracts";
import { requireTenantContext } from "../identity/tenant-context.js";
import { OrganizationModelConnectionError } from "./organization-model-connection-input.js";
import type { OrganizationModelCredentials } from "./organization-model-connections.service.js";

export { organizationModelSecretPrefix };
export type OpenBaoModelCredentialsOptions = OpenBaoModelOptions;

/** 控制面只请求 metadata；不能为复用执行端能力而扩大 BFF Token 的 data 权限。 */
export class OpenBaoModelCredentials implements OrganizationModelCredentials {
  private readonly client: OpenBaoModelClient;
  private readonly personalWriter?: OpenBaoModelClient;
  constructor(options: OpenBaoModelCredentialsOptions, fetchImpl: typeof fetch = fetch, env = process.env, personalTokenFile?: string) {
    this.client = new OpenBaoModelClient(options, fetchImpl, env);
    if (personalTokenFile) this.personalWriter = new OpenBaoModelClient({ ...options, tokenFile: personalTokenFile }, fetchImpl, env);
  }

  async createPersonal(reference: OrganizationModelCredential, apiKey: string) {
    if (!this.personalWriter) throw new OrganizationModelConnectionError(503, "MODEL_CREDENTIAL_UNAVAILABLE", "个人模型凭据服务尚未配置。");
    try { await this.personalWriter.createPersonalApiKey(reference, apiKey); }
    catch { throw new OrganizationModelConnectionError(503, "MODEL_CREDENTIAL_UNAVAILABLE", "个人模型凭据保存失败。"); }
  }

  async verify(reference: OrganizationModelCredential): Promise<void> {
    requireTenantContext();
    try { await this.client.verify(reference); }
    catch { throw new OrganizationModelConnectionError(503, "MODEL_CREDENTIAL_UNAVAILABLE", "模型凭据服务不可用或固定版本已失效。"); }
  }
}
