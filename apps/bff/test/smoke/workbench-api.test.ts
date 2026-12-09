import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createBffHttpServer } from "../../src/server.js";

it("独立主会话 API 校验模型、修订、分页、软删除与来源，重启保留事件且不请求模型", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-workbench-api-"));
  const fetchImpl = vi.fn<typeof fetch>(async url => {
    if (String(url).endsWith("/model-connections")) return Response.json({ connections: [{ reference: "qa", name: "测试" }], configuredModels: [], defaultModel: "" });
    throw new Error(`不得调用其他 Runtime: ${url}`);
  });
  const options = { filePath: join(root, "state.json"), workflowDataRoot: join(root, "workflows"), skillDataRoot: join(root, "skills"), skillsRoot: join(root, "builtin"), registryServiceUrl: "", remoteRegistryUrl: join(root, "registry.json"), agentBaseUrl: "http://127.0.0.1:9999", fetchImpl };
  let server = await createBffHttpServer(options), base = "";
  async function listen() { await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); const address = server.address(); if (!address || typeof address === "string") throw new Error("listen"); base = `http://127.0.0.1:${address.port}/api/workbench`; }
  async function close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  async function api(path: string, body?: unknown, method = "POST") {
    const response = await fetch(base + path, { method: body === undefined ? "GET" : method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json(), cache: response.headers.get("Cache-Control") };
  }
  try {
    await listen();
    expect((await api("/capabilities")).body.data).toEqual({ sessions: true, execution: true });
    for (const origin of ["https://evil.example", "null", "http://localhost.evil.example"]) {
      const denied = await fetch(base + "/sessions", { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ modelId: "qa" }) }); expect(denied.status).toBe(403);
    }
    expect((await fetch(base + "/sessions", { headers: { "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
    expect((await api("/sessions", { modelId: "qa", allowedToolIds: ["bash"] })).status).toBe(400);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect((await api("/sessions", { modelId: "missing" })).status).toBe(400);
    const created = await api("/sessions", { modelId: "qa", title: "真实主会话" });
    expect(created.status).toBe(200); expect(created.cache).toBe("no-store");
    const session = created.body.data;
    expect(session).toMatchObject({ type: "workbench", revision: 0, turns: [], tasks: [], lastSequence: 1 });
    expect((await api("/sessions?limit=1")).body.data.items[0].id).toBe(session.id);
    for (const path of ["/sessions?limit=0", `/sessions/${session.id}/events?after=2`, `/sessions/${session.id}/history?before=-1`]) expect((await api(path)).status).toBe(400);
    expect((await api(`/sessions/${session.id}/history`)).body.data.items).toEqual([]);
    const events = (await api(`/sessions/${session.id}/events?after=0`)).body.data;
    expect(events.items[0]).toMatchObject({ sequence: 1, type: "session.updated", sessionId: session.id });
    for (const body of [null, { revision: "0", lifecycle: "active" }, { revision: 0, lifecycle: "active", allowedToolIds: ["bash"] }]) {
      expect((await api(`/sessions/${session.id}/lifecycle`, body, "PATCH")).status).toBe(400);
    }
    const archived = await api(`/sessions/${session.id}/lifecycle`, { revision: 0, lifecycle: "archived" }, "PATCH"); expect(archived.status).toBe(200);
    expect((await api(`/sessions/${session.id}/lifecycle`, { revision: 0, lifecycle: "deleted" }, "PATCH")).status).toBe(409);
    const deleted = await api(`/sessions/${session.id}/lifecycle`, { revision: archived.body.data.revision, lifecycle: "deleted" }, "PATCH");
    expect((await api(`/sessions/${session.id}`)).status).toBe(404);
    expect((await api(`/sessions/${session.id}/events`)).status).toBe(404);
    const restored = await api(`/sessions/${session.id}/lifecycle`, { revision: deleted.body.data.revision, lifecycle: "active" }, "PATCH"); expect(restored.status).toBe(200);
    expect((await api(`/sessions/${session.id}/messages`, { message: "不能假装执行" })).status).toBe(400);
    await close(); server = await createBffHttpServer(options); await listen();
    expect((await api(`/sessions/${session.id}`)).body.data).toEqual(restored.body.data);
    expect((await api(`/sessions/${session.id}/events?after=1`)).body.data.items.map((event: { sequence: number }) => event.sequence)).toEqual([2, 3, 4]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect((await api("/sessions/not-found" )).status).toBe(404);
  } finally { await close(); await rm(root, { recursive: true, force: true }); }
}, 15000);
