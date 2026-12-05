import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { runWithServiceTenant } from "@orbit/service-auth";
import { OpenBaoModelClient } from "@orbit/service-auth/openbao";
import type { BrowserIdentitySession, OrganizationAgentProfile, OrganizationModelConnection } from "@orbit/runtime-contracts";
import type { AgentVersion } from "@orbit/workflow-core";
import { expect, it } from "vitest";
import { createTestHttpsProxy } from "../../../../scripts/test-https-proxy.mjs";
import { createBffHttpServer } from "../../src/server.js";
import { OpenBaoModelCredentials } from "../../src/models/openbao-model-credentials.js";
import { createKeycloakFixture } from "../helpers/keycloak-fixture.js";
import { cleanupFixture, listenHttp } from "../helpers/workflow-http-fixture.js";

const keycloakPath = process.env.ORBIT_KEYCLOAK_FIXTURE_PATH;
const baoPath = process.env.ORBIT_OPENBAO_FIXTURE_PATH;

function closeServer(server: Server) {
  server.closeAllConnections();
  return new Promise<void>(resolve => server.close(() => resolve()));
}

it.skipIf(!keycloakPath || !baoPath)("个人空间第一步：真实登录、自配模型和 Agent 发布", async () => {
  const cleanup: Array<() => Promise<unknown>> = [];
  const root = await mkdtemp(join(tmpdir(), "orbit-personal-stage-one-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  try {
    const tls = JSON.parse(await readFile(keycloakPath!, "utf8"));
    const bao = JSON.parse(await readFile(baoPath!, "utf8"));
    expect(new URL(bao.baseURL).hostname).toBe("127.0.0.1");
    let backend: string | undefined;
    const proxy: Server = await createTestHttpsProxy(tls.keyPath, tls.certPath, () => backend);
    cleanup.push(() => closeServer(proxy));
    const baseURL = (await listenHttp(proxy)).replace("http:", "https:");
    const identity = await createKeycloakFixture(keycloakPath!, baseURL);
    cleanup.push(identity.close);
    await identity.createPersonalUser("personal-owner");
    await identity.createPersonalUser("personal-outsider");

    const mount = "personal-" + randomUUID();
    const admin = async (path: string, body: unknown) => {
      const response = await fetch(bao.baseURL + "/v1/" + path, {
        method: "POST", headers: { "X-Vault-Token": bao.token, "Content-Type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
      });
      expect(response.ok, path + " " + response.status).toBe(true);
      return response;
    };
    await admin("sys/mounts/" + mount, { type: "kv", options: { version: "2" } });
    const issue = async (capability: "create" | "read") => {
      const policy = capability + "-" + randomUUID();
      await admin("sys/policies/acl/" + policy, { policy: 'path "' + mount + '/data/personal/*" { capabilities = ["' + capability + '"] }' });
      const token = await (await admin("auth/token/create", { policies: [policy], no_default_policy: true, ttl: "5m" })).json();
      const file = join(root, capability + "-token");
      await writeFile(file, token.auth.client_token, { mode: 0o600 });
      return file;
    };
    const writer = await issue("create");
    const reader = await issue("read");
    const options = { baseURL: bao.baseURL, mount, tokenFile: writer };
    const credentials = new OpenBaoModelCredentials(options, fetch, process.env, writer);
    const bff = await createBffHttpServer({
      agentBaseUrl: "http://127.0.0.1:1", agentServiceToken: randomUUID().replaceAll("-", ""),
      filePath: join(root, "business.json"), sopDataRoot: join(root, "sops"), skillDataRoot: join(root, "skills"), modelCredentials: credentials,
      identity: {
        mode: "saas", baseURL, issuerBaseURL: identity.issuer, jwksURL: identity.issuer + "/protocol/openid-connect/certs",
        clientID: identity.clientID, clientSecret: identity.clientSecret, sessionSecret: randomUUID().replaceAll("-", "").repeat(2),
        sessionStorePath: join(root, "sessions.sqlite"), personalAccess: "restricted",
      },
    });
    cleanup.push(() => closeServer(bff));
    backend = await listenHttp(bff);

    const requestAs = async (username: string) => {
      const jar = await identity.login(baseURL, username);
      return (path: string, method = "GET", body?: unknown) => fetch(baseURL + "/api/" + path, {
        method, headers: { Cookie: jar.header(), Origin: baseURL, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(5000),
      });
    };
    const owner = await requestAs("personal-owner");
    const session: BrowserIdentitySession = await (await owner("auth/session")).json();
    expect(session).toMatchObject({ scope: "personal", organizations: [] });
    const outsider = await requestAs("personal-outsider");
    const otherSession: BrowserIdentitySession = await (await outsider("auth/session")).json();
    expect(otherSession.tenantId).not.toBe(session.tenantId);
    expect((await owner("sops")).status).toBe(403);

    const apiKey = randomUUID();
    const modelPath = "organization-model-connections";
    const modelResponse = await owner(modelPath, "POST", { name: "我的模型", provider: "openai", modelId: "test-model", apiKey });
    expect(modelResponse.status).toBe(201);
    const { data: model }: { data: OrganizationModelConnection } = await modelResponse.json();
    expect(JSON.stringify(model)).not.toContain(apiKey);
    expect((await outsider(modelPath + "/" + model.id)).status).toBe(404);
    const tenant = { issuer: session.issuer, tenantId: session.tenantId, subject: session.user.subject };
    const executor = new OpenBaoModelClient({ ...options, tokenFile: reader });
    await expect(runWithServiceTenant(tenant, () => executor.readApiKey(model.credential))).resolves.toBe(apiKey);
    await expect(runWithServiceTenant(tenant, () => new OpenBaoModelClient(options).readApiKey(model.credential))).rejects.toMatchObject({ code: "MODEL_CREDENTIAL_UNAVAILABLE" });

    const agentPath = "organization-agents";
    const agentInput = { name: "销售分析", instructions: "汇总销售表", modelReference: model.reference };
    expect((await outsider(agentPath, "POST", agentInput)).status).toBe(404);
    const agentResponse = await owner(agentPath, "POST", agentInput);
    expect(agentResponse.status).toBe(201);
    const { data: agent }: { data: OrganizationAgentProfile } = await agentResponse.json();
    const publish = await owner(agentPath + "/" + agent.id + "/versions", "POST", { expectedRevision: agent.revision });
    expect(publish.status).toBe(201);
    const { data: version }: { data: AgentVersion } = await publish.json();
    expect(version).toMatchObject({ agentProfileId: agent.id, modelId: model.reference, version: 1 });
  } finally { await cleanupFixture(cleanup); }
}, 45_000);
