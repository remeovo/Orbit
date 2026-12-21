import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { runWithServiceTenant } from "@orbit/service-auth";
import { OpenBaoModelClient } from "@orbit/service-auth/openbao";
import type { AgentSpace, AgentSpaceDetail, AgentSpaceFile, AgentSpaceRun, BrowserIdentitySession, OrganizationAgentProfile, OrganizationModelConnection } from "@orbit/runtime-contracts";
import type { AgentVersion } from "@orbit/workflow-core";
import { expect, it } from "vitest";
import { createTestHttpsProxy } from "../../../../scripts/test-https-proxy.mjs";
import { createBffHttpServer, type BffServerOptions } from "../../src/server.js";
import { OpenBaoModelCredentials } from "../../src/models/openbao-model-credentials.js";
import { createKeycloakFixture } from "../helpers/keycloak-fixture.js";
import { verifyPersonalWorkbenchBrowser } from "../helpers/personal-workbench-browser-live.js";
import { verifyPersonalWorkbench } from "../helpers/personal-workbench-live.js";
import { createStaticWebFixture } from "../helpers/static-web-fixture.mjs";
import { startModelProvider } from "../../../agent-cli/test/fixtures/model-provider.js";
import { cleanupFixture, listenHttp, startAgentProcess, stopAgent } from "../helpers/workflow-http-fixture.js";

const keycloakPath = process.env.ORBIT_KEYCLOAK_FIXTURE_PATH;
const baoPath = process.env.ORBIT_OPENBAO_FIXTURE_PATH;
const runSpace = process.env.ORBIT_AGENT_SPACE_LIVE === "1";
const runBrowser = runSpace && process.env.ORBIT_BROWSER_SMOKE === "1";

function closeServer(server: Server) {
  server.closeAllConnections();
  return new Promise<void>(resolve => server.close(() => resolve()));
}

it.skipIf(!keycloakPath || !baoPath)(runSpace ? "个人空间：从真实 OIDC 到运行报表和复用" : "个人空间第一步：真实登录、自配模型和 Agent 发布", async () => {
  const cleanup: Array<() => Promise<unknown>> = [];
  const root = await mkdtemp(join(tmpdir(), "orbit-personal-stage-one-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  try {
    const tls = JSON.parse(await readFile(keycloakPath!, "utf8"));
    const bao = JSON.parse(await readFile(baoPath!, "utf8"));
    expect(new URL(bao.baseURL).hostname).toBe("127.0.0.1");
    let backend: string | undefined;
    let webURL: string | undefined;
    if (runBrowser) {
      const web = createStaticWebFixture();
      cleanup.push(() => closeServer(web));
      webURL = await listenHttp(web);
    }
    const proxy: Server = await createTestHttpsProxy(tls.keyPath, tls.certPath, (path: string) =>
      webURL && /^\/(studio(?:\?|$)|assets\/)/.test(path) ? webURL : backend);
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
    const serviceToken = randomUUID().replaceAll("-", "");
    const provider = runSpace ? await startModelProvider({ textOnly: true, text: body => {
      const prompt = JSON.stringify(body);
      if (prompt.includes("个人普通对话")) return "这是一条个人回复";
      if (prompt.includes("删除当前输入")) return JSON.stringify({ operation: "delete", index: 0 });
      if (prompt.includes("环比本期与历史")) {
        return JSON.stringify({ operation: "compare", group: "region", measure: "sales", previousGroup: "group", previousMeasure: "total" });
      }
      return JSON.stringify({ operation: "sum", group: "region", measure: "sales" });
    } }) : undefined;
    let agentBaseUrl = "http://127.0.0.1:1";
    if (provider) {
      cleanup.push(provider.close);
      const image = process.env.ORBIT_AGENT_SPACE_TEST_IMAGE_ID;
      if (!image) throw new Error("CSV sandbox image ID is required for the space run test");
      const providerProxy = await createTestHttpsProxy(tls.keyPath, tls.certPath, () => provider.baseUrl);
      cleanup.push(() => closeServer(providerProxy));
      const providerURL = (await listenHttp(providerProxy)).replace("http:", "https:");
      const agentServer = await startAgentProcess(root, serviceToken, 0, { modelProtocol: true, env: {
        MODEL_CONTROL_BASE_URL: baseURL, OPENBAO_ADDR: bao.baseURL, OPENBAO_MODEL_MOUNT: mount,
        OPENBAO_EXECUTOR_TOKEN_FILE: reader, ORBIT_FIXTURE_MODEL_ORIGIN: providerURL,
        ORBIT_AGENT_SPACE_IMAGE_ID: image, ORBIT_AGENT_SPACE_OCI_RUNTIME: process.env.ORBIT_AGENT_SPACE_OCI_RUNTIME ?? "runc",
      } });
      agentBaseUrl = agentServer.baseURL;
      cleanup.push(() => stopAgent(agentServer.child));
    }
    const bffOptions: BffServerOptions = {
      agentBaseUrl, agentServiceToken: serviceToken,
      filePath: join(root, "business.json"), workflowDataRoot: join(root, "sops"), skillDataRoot: join(root, "skills"), modelCredentials: credentials,
      identity: {
        mode: "saas", baseURL, issuerBaseURL: identity.issuer, jwksURL: identity.issuer + "/protocol/openid-connect/certs",
        clientID: identity.clientID, clientSecret: identity.clientSecret, sessionSecret: randomUUID().replaceAll("-", "").repeat(2),
        sessionStorePath: join(root, "sessions.sqlite"), personalAccess: "restricted",
      },
    };
    let bff: Server | undefined;
    const restartBff = async () => {
      if (bff) await closeServer(bff);
      bff = await createBffHttpServer(bffOptions);
      backend = await listenHttp(bff);
    };
    cleanup.push(async () => { if (bff) await closeServer(bff); });
    await restartBff();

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
    if (provider) {
      await verifySpaceRun(owner, outsider, version.id, restartBff, provider);
      expect(provider.requests).toHaveLength(5);
      expect(provider.requests.every(request => request.headers.authorization === "Bearer " + apiKey)).toBe(true);
      expect(provider.requests.every(request => !JSON.stringify(request.body).includes("East"))).toBe(true);
      await verifyPersonalWorkbench(owner, outsider, otherSession.user.subject, model.reference, version.id, restartBff, provider);
      if (runBrowser) {
        const previousCalls = provider.requests.length;
        await verifyPersonalWorkbenchBrowser(baseURL, identity.browserCredentials("personal-owner"), version.id);
        expect(provider.requests).toHaveLength(previousCalls + 2);
      }
      expect(provider.requests.every(request => request.headers.authorization === "Bearer " + apiKey)).toBe(true);
      expect(provider.requests.every(request => !JSON.stringify(request.body).includes("East"))).toBe(true);
    }
  } finally { await cleanupFixture(cleanup); }
}, 150_000);

type AccountRequest = (path: string, method?: string, body?: unknown) => Promise<Response>;

async function verifySpaceRun(
  owner: AccountRequest, outsider: AccountRequest, versionId: string, restartBff: () => Promise<void>,
  provider: Awaited<ReturnType<typeof startModelProvider>>,
) {
  const data = async <T>(response: Response): Promise<T> => {
    expect(response.status).toBe(200);
    return (await response.json()).data;
  };
  const space = await data<AgentSpace>(await owner("agent-spaces", "POST", { name: "两期销售" }));
  const path = "agent-spaces/" + space.id;
  await data(await owner(path + "/agents", "POST", { versionId }));
  expect((await outsider(path)).status).toBe(404);
  const upload = (name: string, csv: string) => owner(path + "/files", "POST", { name, csv }).then(response => data<AgentSpaceFile>(response));
  const detail = () => owner(path).then(response => data<AgentSpaceDetail>(response));
  const run = async (task: string, inputIds: string[], status: AgentSpaceRun["status"]) => {
    const command = { versionId, task, inputIds, requestId: randomUUID() };
    expect(await data<AgentSpaceRun>(await owner(path + "/runs", "POST", command))).toMatchObject({ status: "running" });
    // 一次执行可能包含两个容器和一次模型请求，按浏览器的量级轮询。
    await expect.poll(async () => (await detail()).runs.find(item => item.id === command.requestId)?.status, {
      timeout: 35_000, interval: 500,
    }).not.toBe("running");
    const result = await data<AgentSpaceRun>(await owner(path + "/runs", "POST", command));
    expect(result.status, result.error ?? task).toBe(status);
    expect(result).toMatchObject({ id: command.requestId, inputIds });
    return result;
  };

  const previous = await upload("previous.csv", "region,sales\n-East,99999999999999\n-East,1\n");
  const summary = await run("汇总上期", [previous.id], "succeeded");
  expect(await (await owner(path + "/files/" + summary.outputId)).text()).toBe("group,total\r\n'-East,100000000000000\r\n");
  const current = await upload("current.csv", "region,sales\n-East,99999999999999\n-East,10000000000001\n");
  const comparison = await run("环比本期与历史", [current.id, summary.outputId!], "succeeded");
  expect(await (await owner(path + "/files/" + comparison.outputId)).text())
    .toBe("group,current,previous,change_pct\r\n'-East,110000000000000,100000000000000,10.00\r\n");
  expect((await outsider(path + "/files/" + comparison.outputId)).status).toBe(404);
  const invalid = await upload("invalid.csv", "region,sales\nEast\n");
  expect(await run("汇总错误 CSV", [invalid.id], "failed")).toMatchObject({ outputId: null, error: "SPACE_CSV_INVALID" });
  expect((await owner(path + "/files/" + invalid.id)).status).toBe(200);

  const deletion = await run("删除当前输入", [current.id], "waiting");
  expect(deletion).toMatchObject({ deleteId: current.id });
  expect((await owner(path + "/files/" + current.id)).status).toBe(200);
  const decision = path + "/runs/" + deletion.id + "/decision";
  expect((await outsider(decision, "POST", { approved: true })).status).toBe(404);
  expect(await data<AgentSpaceRun>(await owner(decision, "POST", { approved: true }))).toMatchObject({ status: "succeeded" });
  expect((await owner(decision, "POST", { approved: true })).status).toBe(409);
  expect((await owner(path + "/files/" + current.id)).status).toBe(404);
  await data(await owner(path + "/files/" + current.id + "/restore", "POST", {}));
  expect((await owner(path + "/files/" + current.id)).status).toBe(200);

  const reportPath = path + "/files/" + comparison.outputId;
  const report = await (await owner(reportPath)).text();
  const requestCount = provider.requests.length;
  const interruptedResponses = provider.state.interruptedResponses;
  const interrupted = { versionId, task: "汇总执行中断", inputIds: [current.id], requestId: randomUUID() };
  provider.state.hold = true;
  try {
    expect(await data<AgentSpaceRun>(await owner(path + "/runs", "POST", interrupted))).toMatchObject({ status: "running" });
    await expect.poll(() => provider.requests.length, { timeout: 15_000 }).toBe(requestCount + 1);
    await restartBff();
    await expect.poll(() => provider.state.interruptedResponses, { timeout: 3_000 }).toBe(interruptedResponses + 1);
  } finally { provider.state.hold = false; }

  expect(await data<AgentSpaceRun>(await owner(path + "/runs", "POST", interrupted)))
    .toMatchObject({ status: "failed", error: "SPACE_RUN_INTERRUPTED", outputId: null });
  expect((await detail()).files.some(file => file.runId === interrupted.requestId)).toBe(false);
  expect((await run("重新汇总", [current.id], "succeeded")).outputId).toBeTruthy();
  expect(await (await owner(reportPath)).text()).toBe(report);
  expect((await outsider(reportPath)).status).toBe(404);
  const restored = await detail();
  expect(restored.runs).toEqual(expect.arrayContaining([expect.objectContaining({ id: comparison.id, status: "succeeded" })]));
  expect(restored.files).toEqual(expect.arrayContaining([expect.objectContaining({ id: current.id, trashed: false })]));
}
