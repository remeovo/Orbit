import { expect, it, vi } from "vitest";
import { WorkflowDatabase } from "../../../src/storage/workflow-database.js";
import { WorkbenchRepository } from "../../../src/workbench/workbench.repository.js";
import { WorkbenchStateService } from "../../../src/workbench/workbench-state.service.js";
import { WorkbenchService } from "../../../src/workbench/workbench.service.js";
import { AgentProxyService } from "../../../src/runtime-connection/agent-proxy.service.js";

it("模型目录不可用、畸形或引用不存在时不创建会话，不信任上游返回的近似目录", async () => {
  const db = new WorkflowDatabase({ workflowDatabasePath: ":memory:" });
  try {
    const state = new WorkbenchStateService(new WorkbenchRepository(db));
    const fetchImpl = vi.fn<typeof fetch>();
    const proxy = new AgentProxyService({ agentBaseUrl: "http://127.0.0.1:9999", fetchImpl });
    const service = new WorkbenchService(state, proxy);
    for (const catalog of [null, {}, { connections: [null], configuredModels: [], defaultModel: "" }, { connections: [], configuredModels: [1], defaultModel: "" }]) {
      fetchImpl.mockResolvedValueOnce(Response.json(catalog));
      await expect(service.create({ modelId: "qa" })).rejects.toMatchObject({ status: 502 });
    }
    fetchImpl.mockResolvedValueOnce(Response.json({}, { status: 503 }));
    await expect(service.create({ modelId: "qa" })).rejects.toMatchObject({ status: 503 });
    fetchImpl.mockResolvedValueOnce(Response.json({ connections: [], configuredModels: ["available"], defaultModel: "" }));
    await expect(service.create({ modelId: "qa" })).rejects.toMatchObject({ status: 400 });
    expect(state.list().items).toEqual([]);
    fetchImpl.mockResolvedValueOnce(Response.json({ connections: [{ reference: "qa" }], configuredModels: [], defaultModel: "" }));
    expect(await service.create({ modelId: "qa" })).toMatchObject({ modelId: "qa", revision: 0 });
  } finally { db.onModuleDestroy(); }
});
