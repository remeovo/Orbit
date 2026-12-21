import { builderProfile } from "../fixtures/builder-profile.js";
import { request } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { createBffHttpServer } from "../../src/server.js";
import type { AgentBuilderEvent, AgentBuilderSession } from "@orbit/runtime-contracts";

it("多轮流式会话、幂等回放、并发锁、取消和重启恢复不污染方案", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-builder-http-"));
  const catalog = { ok: true, connections: [{ reference: "connection:qa", name: "QA" }], configuredModels: [], defaultModel: "" };
  let currentProfile = structuredClone(builderProfile);
  let hold = false;
  let invalidResult = false;
  let signal: AbortSignal | undefined;
  let turnCalls = 0;
  const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).endsWith("/agent-builder/profile")) return Response.json(currentProfile);
    if (String(url).endsWith("/model-connections")) return Response.json(catalog);
    if (String(url).endsWith("/agent-builder/turn")) {
      turnCalls++;
      signal = init?.signal as AbortSignal;
      const input = JSON.parse(String(init?.body));
      if (hold) {
        const upstreamSignal = signal!;
        let close!: () => void;
        return new Response(new ReadableStream({
          start(controller) { close = () => controller.close(); upstreamSignal.addEventListener("abort", close, { once: true }); },
          cancel() { upstreamSignal.removeEventListener("abort", close); },
        }), { headers: { "Content-Type": "application/x-ndjson" } });
      }
      return new Response(`${JSON.stringify({ type: "profile", profile: currentProfile })}\n${JSON.stringify({ type: "text", delta: "方案已更新" })}\n${JSON.stringify({ type: "result", result: { text: "方案已更新", plan: { ...input.plan, ...(invalidResult ? { allowedToolIds: ["bash"] } : {}), name: "翻译助手", systemPrompt: "只翻译英文为中文。", preferences: "简洁" }, operations: [{ tool: "update_agent_plan", status: "succeeded", detail: "更新方案", fields: ["name", "systemPrompt"] }], profile: currentProfile, skillVersion: `agent-authoring@${currentProfile.skill.version}`, contextSnapshot: { sessionRevision: input.sessionRevision, memoryRevision: 0, includedMessageIds: input.history.map((m: { id: string }) => m.id), estimatedInputTokens: 100, inputBudgetTokens: 9856, contextWindowTokens: 16000, outputReserveTokens: 2048, toolReserveTokens: 4096, estimator: "tokenx-1.3-margin-20pct", summaryCalls: 0 } } })}\n`);
    }
    throw new Error(`Unexpected upstream ${url}`);
  });
  const options = { agentBaseUrl: "http://127.0.0.1:9999", fetchImpl, filePath: join(root, "state.json"), workflowDataRoot: join(root, "workflows"), skillDataRoot: join(root, "skills"), skillsRoot: join(root, "builtin"), registryServiceUrl: "", remoteRegistryUrl: join(root, "registry.json") };
  let server = await createBffHttpServer(options);
  let base = "";
  async function listen() { await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));const address = server.address();if (!address || typeof address === "string") throw new Error("listen");base = `http://127.0.0.1:${address.port}`; }
  async function api(path: string, body?: unknown) { const r = await fetch(base + path, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });return { status: r.status, ...await r.json() }; }
  try {
    await listen();
    for (const origin of ["https://evil.example", "null", "http://localhost.evil.example", "http://127.0.0.1.evil.example"]) {
      const denied = await fetch(base + "/api/agent-builder/sessions", { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ modelId: "connection:qa" }) });
      expect(denied.status, origin).toBe(403);
      expect((await api("/api/agent-builder/sessions")).data).toEqual([]);
    }
    const crossSite = await fetch(base + "/api/agent-builder/catalog", { headers: { "Sec-Fetch-Site": "cross-site" } });
    expect(crossSite.status).toBe(403);
    const rebound = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(base + "/api/agent-builder/sessions", { headers: { Host: "attacker.example" } }, res => { res.resume();resolve(res.statusCode); });
      req.on("error", reject);req.end();
    });
    expect(rebound).toBe(403);
    const local = await fetch(base + "/api/agent-builder/catalog", { headers: { Origin: "http://localhost:5173" } });
    expect(local.status).toBe(200);
    let session: AgentBuilderSession = (await api('/api/agent-builder/sessions', { modelId: 'connection:qa' })).data;
    const payload = { revision: session.revision, modelId: session.modelId, message: "创建翻译助手", turnId: "turn-1" };
    const response = await fetch(base + `/api/agent-builder/sessions/${session.id}/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    const events: AgentBuilderEvent[] = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
    expect(events.map(event => event.trace?.sequence)).toEqual(events.map((_event, index) => index + 1));
    expect(events.every(event => event.trace?.turnId === payload.turnId)).toBe(true);
    const last = events.at(-1);expect(last?.type).toBe('session');if (last?.type !== 'session') throw new Error('missing session');session = last.session;
    expect((await api('/api/agents')).agents).toHaveLength(0);
    const replay = await fetch(base + `/api/agent-builder/sessions/${session.id}/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });await replay.text();expect(turnCalls).toBe(1);
    session = (await api(`/api/agent-builder/sessions/${session.id}/apply`, { revision: session.revision })).data;
    expect((await api('/api/agents')).agents).toHaveLength(1);
    expect((await api("/api/agent-builder/profile")).data).toEqual(builderProfile);
    expect(session.profile).toEqual(builderProfile);
    currentProfile = { ...currentProfile, skill: { ...currentProfile.skill, version: "1.2.0", contentHash: "d".repeat(64) }, fingerprint: "e".repeat(64) };
    expect((await api(`/api/agent-builder/sessions/${session.id}/profile`, { revision: session.revision, fingerprint: builderProfile.fingerprint })).status).toBe(409);
    const reviewed = await api(`/api/agent-builder/sessions/${session.id}/profile`, { revision: session.revision, fingerprint: currentProfile.fingerprint });
    expect(reviewed.status).toBe(200); expect(reviewed.data.profile).toEqual(currentProfile);
    expect(reviewed.data.messages).toEqual(session.messages); expect(reviewed.data.plan).toEqual(session.plan);
    session = reviewed.data;
    const before = session;
    hold = true;
    const controller = new AbortController();
    const pending = fetch(base + `/api/agent-builder/sessions/${session.id}/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload, revision: session.revision, turnId: 'turn-2' }), signal: controller.signal }).then(r => r.text());
    const cancelled = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(turnCalls).toBe(2));
    expect((await api(`/api/agent-builder/sessions/${session.id}/apply`, { revision: session.revision })).status).toBe(409);
    controller.abort();await cancelled;await vi.waitFor(() => expect(signal?.aborted).toBe(true));
    const afterCancel = (await api(`/api/agent-builder/sessions/${session.id}`)).data;
    expect({ ...afterCancel, turns: before.turns }).toEqual(before);
    expect((await api(`/api/agent-builder/sessions/${session.id}/turns/turn-2`)).data.status).toBe("cancelled");
    hold = false;
    invalidResult = true;
    const unsafe = await fetch(base + `/api/agent-builder/sessions/${session.id}/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload, revision: session.revision, turnId: "unsafe-turn" }) });
    const rejected = (await unsafe.text()).trim().split("\n").map(line => JSON.parse(line));
    expect(rejected.at(-1)?.type).toBe("error");
    expect(rejected.map(event => event.trace?.sequence)).toEqual(rejected.map((_event, index) => index + 1));
    const afterInvalid = (await api(`/api/agent-builder/sessions/${session.id}`)).data;
    expect({ ...afterInvalid, turns: before.turns }).toEqual(before);
    expect((await api(`/api/agent-builder/sessions/${session.id}/turns/unsafe-turn`)).data.status).toBe("failed");
    invalidResult = false; hold = true;
    const explicitStop = await fetch(base + `/api/agent-builder/sessions/${session.id}/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload, revision: session.revision, turnId: "explicit-stop" }) });
    await vi.waitFor(() => expect(turnCalls).toBe(4));
    expect((await api(`/api/agent-builder/sessions/${session.id}/turns/explicit-stop`)).data.status).toBe("running");
    expect((await api(`/api/agent-builder/sessions/${session.id}/turns/explicit-stop/cancel`, {})).status).toBe(200);
    const stopEvents = (await explicitStop.text()).trim().split("\n").map(line => JSON.parse(line));
    expect(stopEvents.at(-1)).toMatchObject({ type: "error", code: "BUILDER_CANCELLED" });
    expect((await api(`/api/agent-builder/sessions/${session.id}/turns/explicit-stop/cancel`, {})).data.status).toBe("cancelled");
    expect((await api(`/api/agent-builder/sessions/${session.id}/turns/absent`)).status).toBe(404);
    expect((await api(`/api/agent-builder/sessions/absent/turns/explicit-stop`)).status).toBe(404);
    hold = false;
    await new Promise<void>(resolve => server.close(() => resolve()));
    server = await createBffHttpServer(options);await listen();
    expect((await api(`/api/agent-builder/sessions/${session.id}`)).data.plan.name).toBe('翻译助手');
    expect((await api('/api/agents')).agents).toHaveLength(1);
    const restored: AgentBuilderSession = (await api(`/api/agent-builder/sessions/${session.id}`)).data;
    expect(restored.planChanges?.[0]?.kind).toBe("ai");
    const editedResponse = await fetch(base + `/api/agent-builder/sessions/${session.id}/plan`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision: restored.revision, plan: { ...restored.plan, name: "人工改名" } }) });
    const edited: AgentBuilderSession = (await editedResponse.json()).data;
    const target = edited.planChanges!.at(-1)!;
    expect((await api(`/api/agent-builder/sessions/${session.id}/plan/undo`, { revision: restored.revision, changeId: target.id })).status).toBe(409);
    const undo = await api(`/api/agent-builder/sessions/${session.id}/plan/undo`, { revision: edited.revision, changeId: target.id });
    expect(undo.status).toBe(200); expect(undo.data.plan).toEqual(restored.plan); expect(undo.data.planSources).toEqual(restored.planSources);
    expect(undo.data.messages).toEqual(restored.messages); expect(undo.data.revision).toBe(edited.revision + 1);
    expect((await api(`/api/agent-builder/sessions/${session.id}/plan/undo`, { revision: edited.revision, changeId: target.id })).status).toBe(409);
    expect(turnCalls).toBe(4);
  } finally { server.closeAllConnections();await new Promise<void>(resolve => server.close(() => resolve()));await rm(root, { recursive: true, force: true }); }
}, 15_000);
