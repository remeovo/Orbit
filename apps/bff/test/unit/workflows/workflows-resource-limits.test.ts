import { afterEach, describe, expect, it } from "vitest";
import { WorkflowDatabase } from "../../../src/storage/workflow-database.js";
import { SqliteWorkflowsRepository } from "../../../src/workflows/sqlite-workflows.repository.js";
import { WorkflowsService } from "../../../src/workflows/workflows.service.js";
import { OrganizationOperationsService } from "../../../src/identity/organization-operations.service.js";
import { createTestDraft } from "./test-fixtures.js";
import { builtinNodeRegistry } from "@orbit/workflow-core";

const databases: WorkflowDatabase[] = [];
afterEach(() => databases.splice(0).forEach((database) => database.onModuleDestroy()));
function setup() {
  const database = new WorkflowDatabase({ workflowDatabasePath: ":memory:" }); databases.push(database);
  const repository = new SqliteWorkflowsRepository(database);
  return { repository, service: new WorkflowsService(repository, database, new OrganizationOperationsService(database)) };
}

describe("WORKFLOW 持久化资源边界", () => {
  it("创建、导入和保存拒绝超大定义，原有草稿不被修改", () => {
    const { service, repository } = setup();
    const original = service.createDraft(createTestDraft());
    const oversized = { ...original, metadata: { secret: "中".repeat(400_000) } };
    for (const invoke of [() => service.createDraft({ ...oversized, id: "other" }),
      () => service.importDraft(oversized), () => service.previewImport(oversized),
      () => service.saveDraft(original.id, { expectedRevision: 0, draft: oversized })]) {
      expect(invoke).toThrowError(expect.objectContaining({ code: "WORKFLOW_RESOURCE_LIMIT", statusCode: 413 }));
    }
    expect(repository.listDrafts()).toEqual([original]);
  });

  it("发布也重新检查历史数据和容器规模，失败时不生成版本", async () => {
    const { service, repository } = setup();
    const draft = createTestDraft();
    const definition = builtinNodeRegistry.get("iteration")!;
    const config = definition.createDefaultConfig();
    config.maxItems = 1_001;
    draft.nodes.push({ kind: "builtin", id: "container", type: "iteration", version: 1, label: "iteration", position: { x: 0, y: 0 }, config, ports: definition.createPorts(config) });
    expect(() => service.createDraft(draft)).toThrowError(expect.objectContaining({ diagnosticCode: "workflow.iteration-limit", statusCode: 422 }));
    repository.createDraft(draft);
    await expect(service.publish(draft.id, { expectedRevision: 0 })).rejects.toMatchObject({ diagnosticCode: "workflow.iteration-limit" });
    expect(repository.listVersions(draft.id)).toEqual([]);
  });
});
