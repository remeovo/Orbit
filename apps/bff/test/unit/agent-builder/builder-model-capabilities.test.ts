import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { AgentBuilderService } from "../../../src/agent-builder/agent-builder.service.js";
import { AgentProfileRepository } from "../../../src/agents/agent-profile.repository.js";
import { AgentProfileService } from "../../../src/agents/agent-profile.service.js";
import { AgentProxyService } from "../../../src/runtime-connection/agent-proxy.service.js";
import { LocalStoreService } from "../../../src/storage/local-store.service.js";
import { WorkflowDatabase } from "../../../src/storage/workflow-database.js";
import type { ModelCapabilities } from "@orbit/runtime-contracts";
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
async function fixture(capabilities?: ModelCapabilities) {
  const root = await mkdtemp(join(tmpdir(), "orbit-bff-model-")); const store = new LocalStoreService({ filePath: join(root, "state.json") }); const db = new WorkflowDatabase({ workflowDatabasePath: ":memory:" });
  cleanup.push(async () => { db.onModuleDestroy(); store.onModuleDestroy(); await rm(root, { recursive: true, force: true }); });
  const skills = { listSkills: async () => [] };
  const stream = vi.fn(async () => new Response(JSON.stringify({ type: "error", code: "BUILDER_MODEL_FAILED", message: "本地模拟模型失败" }) + "\n"));
  const proxy = new AgentProxyService({ agentBaseUrl: "http://127.0.0.1:9999", fetchImpl: async url => String(url).endsWith("/model-connections") ? Response.json({ connections: [], configuredModels: ["qa", "unknown"], defaultModel: "qa", ...(capabilities ? { modelCapabilities: [{ reference: "qa", capabilities }] } : {}) }) : stream() });
  const service = new AgentBuilderService(store, new AgentProfileService(new AgentProfileRepository(store, db), skills), skills, proxy);
  const session = await service.create({ modelId: "qa" });
  return { service, session, stream, send: () => service.turn(session.id, { revision: 0, modelId: "qa", message: "翻译助手", turnId: "t1" }, () => {}, new AbortController().signal) };
}
it.each([{ tools: "unsupported", configuration: "ready" }, { tools: "supported", configuration: "ready", contextWindowTokens: 4096 }, { tools: "unknown", configuration: "invalid", reason: "配置有误" }] as ModelCapabilities[])("明确不可用的能力在运行请求前阻断且保留方案", async capabilities => {
  const qa = await fixture(capabilities);
  const catalog = await qa.service.catalog(); expect(catalog.models).toHaveLength(2); expect(catalog.models[0]?.capabilities).toEqual(capabilities);
  await expect(qa.send()).rejects.toMatchObject({ code: "BUILDER_MODEL_UNAVAILABLE" }); expect(qa.stream).not.toHaveBeenCalled();
  const saved = await qa.service.get(qa.session.id); expect(saved.plan).toEqual(qa.session.plan); expect(saved.messages).toEqual([]); expect(saved.turns?.at(-1)?.error?.code).toBe("BUILDER_MODEL_UNAVAILABLE");
});
it("未知能力仍可试用，缺失元数据的旧 Runtime 不冒充已支持", async () => {
  const qa = await fixture(); const catalog = await qa.service.catalog(); expect(catalog.models[0]?.capabilities).toBeUndefined();
  await expect(qa.send()).rejects.toMatchObject({ code: "BUILDER_MODEL_FAILED" }); expect(qa.stream).toHaveBeenCalledOnce();
});
it("畸形能力目录不回退成可用模型", async () => {
  const qa = await fixture({ tools: "yes", configuration: "ready", apiKey: "hidden" } as unknown as ModelCapabilities);
  await expect(qa.service.catalog()).rejects.toMatchObject({ code: "BUILDER_UNAVAILABLE" });
  await expect(qa.send()).rejects.toThrow(); expect(qa.stream).not.toHaveBeenCalled();
});
