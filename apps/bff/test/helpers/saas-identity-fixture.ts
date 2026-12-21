import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request as httpRequest, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, expect } from "vitest";
import { decodeServiceTenant, SERVICE_TENANT_HEADER } from "@orbit/service-auth";
import type { WorkflowRunSnapshot } from "@orbit/workflow-core";
import type { AgentSpaceExecution } from "@orbit/runtime-contracts";
import { createBffHttpServer } from "../../src/server.js";


const servers: Server[] = [];
const roots: string[] = [];

async function listen(server: Server, port = 0) {
  servers.push(server);
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server address unavailable");
  return `http://127.0.0.1:${address.port}`;
}

async function availablePort() {
  const probe = createServer();
  const url = await listen(probe);
  const port = Number(new URL(url).port);
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  servers.splice(servers.indexOf(probe), 1);
  return port;
}

afterEach(async () => {
  for (const server of servers.splice(0).reverse()) {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

export async function fixture(personalAccess?: "restricted", browser = false, organizationSpaceAccess?: "restricted", organizationSpaceRun = false) {
  const root = await mkdtemp(join(tmpdir(), "orbit-saas-identity-")); roots.push(root);
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const { privateKey: wrongPrivateKey } = await generateKeyPair("RS256");
  const jwk = { ...await exportJWK(publicKey), kid: "test-key", use: "sig", alg: "RS256" };
  const codes = new Map<string, { challenge: string; nonce: string }>();
  const state = { tokenHits: 0, upstreamHits: 0, holdCsv: false, cancelledCsv: 0, clientAuthValid: false, pkceValid: false, variant: "valid", subject: "user-1", audience: "orbit-web", organization: { alpha: { id: "org-a" }, beta: { id: "org-b" } } as Record<string, { id: string }>, organizationRoles: undefined as unknown };
  let issuer = "";
  const provider = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", issuer || "http://127.0.0.1");
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body));
    };
    if (url.pathname === "/.well-known/openid-configuration") {
      json(200, { issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`,
        response_types_supported: ["code"], grant_types_supported: ["authorization_code"],
        token_endpoint_auth_methods_supported: ["client_secret_basic"], id_token_signing_alg_values_supported: ["RS256"], code_challenge_methods_supported: ["S256"] });
      return;
    }
    if (url.pathname === "/jwks") { json(200, { keys: [jwk] }); return; }
    if (url.pathname === "/authorize") {
      if (url.searchParams.get("code_challenge_method") !== "S256") { json(400, { error: "pkce_required" }); return; }
      const code = randomUUID();
      codes.set(code, { challenge: url.searchParams.get("code_challenge") ?? "", nonce: url.searchParams.get("nonce") ?? "" });
      const callback = new URL(url.searchParams.get("redirect_uri") ?? "");
      callback.searchParams.set("code", code);
      callback.searchParams.set("state", url.searchParams.get("state") ?? "");
      res.writeHead(302, { Location: callback.toString() }); res.end();
      return;
    }
    if (url.pathname === "/token" && req.method === "POST") {
      state.tokenHits++;
      const raw: Buffer[] = [];
      for await (const chunk of req) raw.push(Buffer.from(chunk));
      const body = new URLSearchParams(Buffer.concat(raw).toString("utf8"));
      const challenge = codes.get(body.get("code") ?? "");
      const digest = createHash("sha256").update(body.get("code_verifier") ?? "").digest("base64url");
      const basicParts = Buffer.from(req.headers.authorization?.split(" ")[1] ?? "", "base64").toString("utf8").split(":");
      state.clientAuthValid = req.headers.authorization?.startsWith("Basic ") === true && decodeURIComponent(basicParts[0] ?? "") === "orbit-web" && decodeURIComponent(basicParts[1] ?? "") === "client-secret";
      state.pkceValid = !!challenge && challenge.challenge === digest;
      if (!state.clientAuthValid || !state.pkceValid) {
        json(401, { error: "invalid_grant" }); return;
      }
      codes.delete(body.get("code") ?? "");
      const id_token = await new SignJWT({ nonce: state.variant === "nonce" ? "wrong-nonce" : challenge.nonce, sid: "sid-1", organization: state.variant === "personal" ? undefined : state.variant === "organization" ? {} : state.organization,
        ...(state.organizationRoles === undefined ? {} : { orbit_org_roles: state.organizationRoles }) })
        .setProtectedHeader({ alg: "RS256", kid: "test-key" }).setIssuer(state.variant === "issuer" ? "https://wrong.example" : issuer)
        .setAudience(state.variant === "audience" ? "other-client" : state.audience)
        .setSubject(state.subject).setIssuedAt().setExpirationTime("5m").sign(state.variant === "signature" ? wrongPrivateKey : privateKey);
      json(200, { token_type: "Bearer", access_token: "access-secret-not-to-persist", refresh_token: "refresh-secret-not-to-persist", expires_in: 300, id_token });
      return;
    }
    json(404, { error: "not_found" });
  });
  issuer = await listen(provider);
  const executions: { caller: string; tenantId: string; command: AgentSpaceExecution }[] = [];
  const credentials: string[] = [];
  const workflowStarts: unknown[] = [];
  const workflowSnapshots = new Map<string, WorkflowRunSnapshot>();
  const workflowCancellations: string[] = [];
  const upstream = await listen(createServer(async (req, res) => {
    state.upstreamHits++;
    if (req.method === "POST" && req.url === "/workflow-runs") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      workflowStarts.push(JSON.parse(Buffer.concat(chunks).toString()));
      // 记录已收到的启动，但不确认结果，验证 BFF 留下原运行 ID。
      res.destroy();
      return;
    }
    const cancel = req.method === "POST" && req.url?.match(/^\/workflow-runs\/([^/]+)\/cancel$/);
    if (cancel) {
      const run = workflowSnapshots.get(cancel[1]);
      if (!run) { res.writeHead(404); res.end(); return; }
      workflowCancellations.push(run.id);
      const cancelled = { ...run, status: "cancelled" as const, finishedAt: Date.now() };
      workflowSnapshots.set(run.id, cancelled);
      res.writeHead(202, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, run: cancelled }));
      return;
    }
    if (req.method === "GET" && req.url?.startsWith("/workflow-runs/")) {
      const run = workflowSnapshots.get(req.url.slice("/workflow-runs/".length));
      res.writeHead(run ? 200 : 404, { "Content-Type": "application/json" });
      res.end(JSON.stringify(run ? { ok: true, run } : { ok: false, error: { code: "WORKFLOW_RUN_NOT_FOUND" } }));
      return;
    }
    if (req.url !== "/agent-space/run") { res.end("upstream"); return; }
    const caller = decodeServiceTenant(String(req.headers[SERVICE_TENANT_HEADER]));
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const command = JSON.parse(Buffer.concat(chunks).toString()) as AgentSpaceExecution;
    executions.push({ caller: caller.subject, tenantId: caller.tenantId, command });
    if (state.holdCsv) {
      res.once("close", () => { if (!res.writableEnded) state.cancelledCsv++; });
      return;
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ data: command.task === "移除本期表" ? { deleteId: command.files[0].id }
      : { csv: command.files.length === 2 ? "group,current,previous,change_pct\nEast,20,10,100.00\n" : "group,total\nEast,10\n" } }));
  }));
  const port = await availablePort();
  const baseURL = `http://127.0.0.1:${port}`;
  const sessionStorePath = join(root, ".sessions", "session.sqlite");
  const bff = await createBffHttpServer({
    agentBaseUrl: upstream, agentServiceToken: "test-service-token-0123456789abcdef",
    filePath: join(root, "business.json"), skillDataRoot: join(root, "skills"), workflowDataRoot: join(root, "sops"),
    modelCredentials: { async verify() {}, async createPersonal(_reference, apiKey) { credentials.push(apiKey); } },
    identity: { mode: "saas", baseURL, issuerBaseURL: issuer, jwksURL: `${issuer}/jwks`, clientID: "orbit-web", clientSecret: "client-secret", sessionSecret: "a1".repeat(32), sessionStorePath, personalAccess, organizationSpaceAccess,
      ...(organizationSpaceRun ? { workflowAccess: "restricted", modelAccess: "restricted", chatAccess: "restricted" } as const : {}) },
  });
  if (browser) {
    const { createStaticWebFixture } = await import("./static-web-fixture.mjs");
    const webURL = await listen(createStaticWebFixture());
    const bffURL = await listen(bff);
    await listen(createServer((req, res) => {
      const path = req.url ?? "/";
      const target = /^\/(api|auth)(\/|$)/.test(path) ? bffURL : webURL;
      const upstream = httpRequest(new URL(path, target), { method: req.method, headers: req.headers }, reply => {
        res.writeHead(reply.statusCode ?? 502, reply.headers);
        reply.pipe(res);
      });
      upstream.on("error", () => res.destroy());
      req.pipe(upstream);
    }), port);
  } else await listen(bff, port);
  return { baseURL, issuer, privateKey, root, sessionStorePath, state, executions, credentials, workflowStarts, workflowSnapshots, workflowCancellations };
}

function cookieJar() {
  const jar = new Map<string, string>();
  return {
    header: () => [...jar.values()].join("; "),
    names: () => [...jar.keys()],
    receive(response: Response) {
      for (const item of response.headers.getSetCookie()) {
        const cookie = item.split(";")[0];
        const name = cookie.split("=")[0];
        if (cookie.endsWith("=")) jar.delete(name); else jar.set(name, cookie);
      }
    },
  };
}

export async function login(baseURL: string, _issuer: string) {
  const jar = cookieJar();
  const start = await fetch(`${baseURL}/auth/login?returnTo=https%3A%2F%2Fevil.example`, { redirect: "manual" });
  expect(start.status).toBe(302);
  jar.receive(start);
  const authorize = await fetch(start.headers.get("location")!, { redirect: "manual" });
  expect(authorize.status).toBe(302);
  const callbackUrl = authorize.headers.get("location")!;
  expect(new URL(callbackUrl).origin).toBe(baseURL);
  const callback = await fetch(callbackUrl, { headers: { Cookie: jar.header() }, redirect: "manual" });
  jar.receive(callback);
  return { jar, callback };
}
