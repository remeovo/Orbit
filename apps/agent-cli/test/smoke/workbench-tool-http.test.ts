import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkbenchSessionView } from "@orbit/runtime-contracts";
import { expect, it, vi } from "vitest";
import { createBuilderLiveHttp } from "../fixtures/builder-live-http.js";
import { startModelProvider } from "../fixtures/model-provider.js";

/** 构建后复用生产 HTTP 入口，仅在本机模拟供应商的工具响应。 */
it.skipIf(!process.env.ORBIT_WORKBENCH_TOOL_HTTP)("主对话通过真实 BFF 和 Agent HTTP 执行工具，失败可查询且重放不会重复写入", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-workbench-tool-http-"));
  const scenarios = [
    { name: "create", tool: { name: "create_agent", input: { name: "术语翻译", systemPrompt: "翻译并保留术语", modelId: "qa-create" } }, outcome: "succeeded" },
    { name: "wrong-args", tool: { name: "run_workflow", input: { agentId: "wrong", revision: "0" } }, outcome: "failed" },
    { name: "unknown-tool", tool: { name: "rename_agent", input: { agentId: "wrong", name: "译者" } }, outcome: "failed" },
    { name: "missing-target", tool: { name: "update_agent", input: { agentId: "absent", revision: 0, patch: { name: "译者" } } }, outcome: "failed", operationError: "WORKBENCH_NOT_FOUND" },
  ] as const;
  const providers: Array<Awaited<ReturnType<typeof startModelProvider>>> = [];
  let qa: Awaited<ReturnType<typeof createBuilderLiveHttp>> | undefined;
  try {
    for (const { tool } of scenarios) providers.push(await startModelProvider({ tool, text: () => "操作成功" }));
    const config = join(root, "models.json");
    await writeFile(config, JSON.stringify({
      providers: Object.fromEntries(scenarios.map(({ name }, index) => [name, { provider: "openai-compatible", baseUrl: providers[index]!.baseUrl }])),
      models: Object.fromEntries(scenarios.map(({ name }) => [`qa-${name}`, { provider: name, modelId: "test", supportsTools: true }])),
    }));
    const reserved = createServer();
    await new Promise<void>(resolve => reserved.listen(0, "127.0.0.1", resolve));
    const address = reserved.address();
    await new Promise<void>(resolve => reserved.close(() => resolve()));
    if (!address || typeof address === "string") throw new Error("无空闲测试端口。");
    qa = await createBuilderLiveHttp(root, address.port, {
      ORBIT_WORKBENCH_BFF_URL: `http://127.0.0.1:${address.port}`,
      MODEL_CONFIG_FILE: config,
      MODEL_CODING: "",
    });
    const { api } = qa;
    for (const [index, scenario] of scenarios.entries()) {
      const session = await api<WorkbenchSessionView>("/api/workbench/sessions", { modelId: `qa-${scenario.name}` });
      const path = `/api/workbench/sessions/${session.id}`;
      const payload = { turnId: randomUUID(), revision: session.revision, message: `执行指定产品操作 ${scenario.name}` };
      await api(`${path}/messages`, payload);
      const view = await vi.waitFor(async () => {
        const current = await api<WorkbenchSessionView>(path);
        expect(current.turns.at(-1)?.status).not.toBe("running");
        return current;
      }, { timeout: 10000, interval: 50 });
      const turn = view.turns.at(-1);
      expect(turn?.status, JSON.stringify(turn?.error)).toBe(scenario.outcome);
      if (scenario.outcome === "succeeded") {
        expect(view.operations).toMatchObject([{ tool: "create_agent", status: "succeeded" }]);
        expect(view.resources).toMatchObject([{ type: "agent", id: view.operations[0]?.reservedId }]);
        expect(turn?.reply).toBe("操作成功");
      } else {
        expect(turn?.error?.code).toBe("WORKBENCH_TOOL_FAILED");
        expect(turn?.reply).toBeUndefined();
        expect(view.resources).toEqual([]);
        if ("operationError" in scenario) {
          expect(view.operations).toMatchObject([{ tool: scenario.tool.name, status: "failed", error: { code: scenario.operationError } }]);
        } else {
          expect(view.operations).toEqual([]);
        }
      }
      expect(await api(`${path}/messages`, payload)).toMatchObject({ replayed: true });
      expect((await api<WorkbenchSessionView>(path)).lastSequence).toBe(view.lastSequence);
      expect(providers[index]!.requests).toHaveLength(scenario.outcome === "succeeded" ? 2 : 1);
    }
    expect((await api<{ agents: unknown[] }>("/api/agents")).agents).toMatchObject([{ name: "术语翻译" }]);
  } finally {
    await qa?.close();
    await Promise.all(providers.map(provider => provider.close()));
    await rm(root, { recursive: true, force: true });
  }
}, 60000);
