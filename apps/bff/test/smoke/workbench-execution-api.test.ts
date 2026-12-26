import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createBffHttpServer } from "../../src/server.js";
import type { WorkbenchSessionView, WorkbenchRuntimeInput } from "@orbit/runtime-contracts";

it("主会话 HTTP 启动幂等、真实工具回调授权、刷新查询与停止传播，失败保留已创建资源", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-workbench-execution-"));
  const token = "service-token-for-test-0123456789abcdef", auth = `Bearer ${token}`;
  let base = "", modelCalls = 0, aborts = 0, mode = "create", grant = "";
  const progress = { generation: { calls: 1, completedCalls: 1, knownUsageCalls: 0 }, summary: { calls: 0, completedCalls: 0, knownUsageCalls: 0 }, reservedTokens: 5000, contextWindowTokens: 16000 };
  const fetchImpl: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === "/model-connections") return Response.json({ connections: [], configuredModels: ["qa"], defaultModel: "qa" });
    if (path !== "/workbench/turn") throw new Error(`Unexpected ${path}`);
    modelCalls++;
    const input: WorkbenchRuntimeInput = JSON.parse(String(init?.body)); grant = input.grant;
    expect(input.toolIds).toEqual(expect.arrayContaining(["create_agent", "design_agent", "run_workflow", "list_models"]));
    expect(input.toolIds.filter(tool => /^(get|import)_(skill|workflow)_attachment$/.test(tool))).toEqual([]);
    const activeMode = mode;
    const contextSnapshot = { sessionRevision: input.sessionRevision, memoryRevision: 0, includedMessageIds: input.history.flatMap(pair => [`w${pair.ordinal}-user`, `w${pair.ordinal}-assistant`]), estimatedInputTokens: 2000, inputBudgetTokens: 7808, contextWindowTokens: 16000, outputReserveTokens: 4096, toolReserveTokens: 4096, estimator: "tokenx-1.3-margin-20pct", summaryCalls: 0 };
    if (activeMode === "clarify") {
      const noGeneration = { ...progress, generation: { calls: 0, completedCalls: 0, knownUsageCalls: 0 }, reservedTokens: 0 };
      const events = [{ type: "progress", progress: noGeneration }, { type: "result", text: "请提供要复跑的原运行 ID。", progress: noGeneration, contextSnapshot }];
      return new Response(events.map(event => JSON.stringify(event) + "\n").join(""));
    }
    if (activeMode === "hold") {
      let ended = false;
      return new Response(new ReadableStream({ start(controller) { init?.signal?.addEventListener("abort", () => { aborts++; if (!ended) { ended = true; controller.close(); } }, { once: true }); }, cancel() { ended = true; } }));
    }
    const operation = { operationId: `create-${input.turnId}`, tool: "create_agent", arguments: { name: "译者", systemPrompt: "翻译技术文档", modelId: "qa" } };
    for (const headers of [{ Origin: base }, { "Sec-Fetch-Site": "same-origin" }, { Authorization: "Bearer forged" }]) {
      const rejected = await fetch(`${base}/api/workbench/internal/tools`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: auth, "X-Orbit-Workbench-Grant": grant, ...headers }, body: JSON.stringify(operation) }); expect(rejected.status).toBe(403);
    }
    const invoke = () => fetch(`${base}/api/workbench/internal/tools`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: auth, "X-Orbit-Workbench-Grant": grant }, body: JSON.stringify(operation) }).then(response => response.json());
    const first = await invoke(), duplicate = await invoke(); expect(first).toEqual(duplicate); expect(first.data.status).toBe("succeeded");
    const events = activeMode === "incomplete" ? [{ type: "text", delta: "半轮" }] : [{ type: "progress", progress }, { type: "result", text: "已创建草稿", progress, contextSnapshot }];
    return new Response(events.map(event => JSON.stringify(event) + "\n").join(""));
  };
  const server = await createBffHttpServer({ agentBaseUrl: "http://127.0.0.1:9999", agentServiceToken: token, fetchImpl, filePath: join(root, "state.json"), workflowDataRoot: join(root, "workflows"), skillDataRoot: join(root, "skills"), skillsRoot: join(root, "builtin"), registryServiceUrl: "", remoteRegistryUrl: join(root, "registry.json") });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); const address = server.address(); if (!address || typeof address === "string") throw new Error("listen"); base = `http://127.0.0.1:${address.port}`;
  async function api(path: string, body?: unknown, method = body === undefined ? "GET" : "POST") {
    const response = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, ...await response.json() };
  }
  async function done(id: string) {
    let view!: WorkbenchSessionView;
    await expect.poll(async () => { view = (await api(`/api/workbench/sessions/${id}`)).data; return view.turns.at(-1)?.status; }, { timeout: 5000 }).not.toBe("running"); return view;
  }
  try {
    const { data: space } = await api("/api/local-agent-spaces", { name: "测试空间" });
    expect((await api("/api/workbench/sessions", { modelId: "qa", workspaceId: "missing" })).status).toBe(404);
    const created = (await api("/api/workbench/sessions", { modelId: "qa" })).data;
    const path = `/api/workbench/sessions/${created.id}`;
    const request = { turnId: "first", revision: 0, message: "创建译者" };
    expect((await api(path + "/messages", request)).data.replayed).toBe(false);
    const finished = await done(created.id); expect(finished.turns[0]?.status).toBe("succeeded"); expect(finished.operations).toHaveLength(1);
    expect(finished.resources).toEqual([{ type: "agent", id: finished.operations[0]?.reservedId, revision: 0 }]);
    expect((await api(path + "/messages", request)).data.replayed).toBe(true); expect(modelCalls).toBe(1);
    expect((await api(path + "/messages", { ...request, message: "篡改" })).status).toBe(409);
    expect((await api(path + "/events?after=0")).data.items.length).toBeGreaterThan(2); expect(modelCalls).toBe(1);
    const expired = await fetch(base + "/api/workbench/internal/tools", { method: "POST", headers: { "Content-Type": "application/json", Authorization: auth, "X-Orbit-Workbench-Grant": grant }, body: JSON.stringify({ operationId: "late", tool: "list_agents", arguments: {} }) }); expect(expired.status).toBe(403);
    mode = "incomplete";
    await api(path + "/messages", { turnId: "broken", revision: finished.revision, message: "再建一个" });
    const failed = await done(created.id); expect(failed.turns.at(-1)?.status).toBe("failed"); expect(failed.resources).toHaveLength(2); expect(failed.operations.every(operation => operation.status === "succeeded")).toBe(true);
    mode = "hold";
    await api(path + "/messages", { turnId: "held", revision: failed.revision, message: "等待" });
    await expect.poll(() => modelCalls).toBe(3);
    const running = (await api(path)).data as WorkbenchSessionView;
    expect((await api(path + "/workspace", { revision: running.revision, workspaceId: space.id }, "PATCH")).status).toBe(409);
    await api(path + "/turns/held/cancel", {});
    expect((await done(created.id)).turns.at(-1)?.status).toBe("cancelled"); await expect.poll(() => aborts).toBe(1);
    const stopped = await done(created.id);
    expect((await api(path + "/workspace", { revision: stopped.revision, workspaceId: "missing" }, "PATCH")).status).toBe(404);
    const { data: moved } = await api(path + "/workspace", { revision: stopped.revision, workspaceId: space.id }, "PATCH");
    expect(moved).toMatchObject({ id: created.id, workspaceId: space.id, turns: stopped.turns, resources: stopped.resources });
    expect((await api("/api/workbench/sessions")).data.items).toContainEqual(expect.objectContaining({ id: created.id, workspaceId: space.id }));
    expect((await api(path + "/workspace", { revision: stopped.revision, workspaceId: null }, "PATCH")).status).toBe(409);
    expect((await api(path + "/workspace", { revision: moved.revision, workspaceId: null }, "PATCH")).data.workspaceId).toBeNull();
    mode = "clarify";
    const latest = (await api(path)).data as WorkbenchSessionView;
    await api(path + "/messages", { turnId: "clarification", revision: latest.revision, message: "请按原输入复跑。" });
    const clarified = await done(created.id);
    expect(clarified.turns.at(-1)).toMatchObject({ status: "succeeded", reply: "请提供要复跑的原运行 ID。", progress: { generation: { calls: 0 } } });
    expect(clarified.operations).toEqual(latest.operations);
    expect((await api("/api/agents")).agents).toHaveLength(2);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(root, { recursive: true, force: true }); }
}, 15000);
