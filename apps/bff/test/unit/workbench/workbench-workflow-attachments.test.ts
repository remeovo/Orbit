import { builtinNodeRegistry, type WorkflowDraft } from "@orbit/workflow-core";
import { expect, it } from "vitest";
import { createWorkbenchFixture } from "../../fixtures/workbench.js";
import { createTestDraft } from "../workflows/test-fixtures.js";

const auth = "Bearer service-token-for-test-0123456789abcdef";

it("按原会话预览、导入并修改同一草稿，重放不会覆盖或重复创建", async () => {
  const qa = await createWorkbenchFixture();
  try {
    const original = qa.workflows.createDraft(createTestDraft("existing"));
    const a = qa.state.create({ modelId: "qa" }), b = qa.state.create({ modelId: "qa" });
    const input = { kind: "workflow", name: "flow.json", package: { ...original, name: "已上传流程", metadata: { privateConfig: "private-workflow-content" } } };
    const attachment = await qa.attachments.upload(a.id, input);
    expect(await qa.attachments.upload(a.id, input)).toEqual(attachment);
    expect(await qa.attachments.previewWorkflow(a.id, attachment.id)).toMatchObject({ publishable: true, nodes: [{ id: "start" }, { id: "end" }], edges: [{ id: "edge" }] });
    expect(JSON.stringify(await qa.attachments.list(a.id))).not.toContain("private-workflow-content");
    await expect(qa.attachments.previewWorkflow(b.id, attachment.id)).rejects.toMatchObject({ status: 404 });
    await expect(qa.attachments.getSkill(a.id, attachment.id)).rejects.toMatchObject({ code: "WORKBENCH_ATTACHMENT_INVALID" });
    for (const input of [
      { kind: "skill", name: "wrong-type.json", package: original },
      { kind: "workflow", name: "wrong-schema.json", package: { ...original, schemaVersion: 1 } },
      { kind: "workflow", name: "bad-node.json", package: { ...original, nodes: original.nodes.map(({ position: _position, ...node }) => node) } },
    ]) await expect(qa.attachments.upload(a.id, input)).rejects.toMatchObject({ code: "WORKBENCH_ATTACHMENT_INVALID" });
    expect(qa.workflows.listDrafts()).toEqual([original]);
    qa.state.begin(a.id, { turnId: "confirm", revision: a.revision, message: "确认导入草稿" });
    const grant = qa.grants.open(a.id, "confirm");
    const call = (tool: string, args: Record<string, unknown>, operationId: string = crypto.randomUUID()) => qa.operations.call(grant.token, auth, { operationId, tool, arguments: args });
    const args = { attachmentId: attachment.id };
    expect(await call("get_workflow_attachment", args)).toMatchObject({ status: "succeeded", result: { nodeCount: 2, edgeCount: 1, publishable: true } });
    const result = await call("import_workflow_attachment", args, "confirm-once");
    expect(result).toMatchObject({ status: "succeeded", result: { attachmentId: attachment.id, revision: 0 }, resources: [{ type: "workflow", revision: 0 }] });
    const [draft] = result.resources;
    expect(draft!.id).not.toBe(original.id);
    expect(await call("import_workflow_attachment", args, "confirm-once")).toEqual(result);
    expect(await call("update_workflow_draft", { workflowId: draft!.id, revision: 0, patch: { name: "复核后的流程" } })).toMatchObject({ status: "succeeded", resources: [{ id: draft!.id, revision: 1 }] });
    expect(await call("import_workflow_attachment", args)).toMatchObject({ status: "succeeded", resources: [{ id: draft!.id, revision: 1 }] });
    expect(qa.workflows.getDraft(draft!.id).name).toBe("复核后的流程");
    expect(qa.workflows.getDraft(original.id)).toEqual(original);
    expect(qa.workflows.listDrafts()).toHaveLength(2);
    expect(await qa.attachments.previewWorkflow(a.id, attachment.id)).toMatchObject({ workflowId: draft!.id });
    qa.workflows.deleteDraft(draft!.id, 1);
    expect(await qa.attachments.previewWorkflow(a.id, attachment.id)).toMatchObject({ attachment: { importedAt: expect.any(Number) }, workflowId: undefined });
    expect(await call("import_workflow_attachment", args)).toMatchObject({ status: "failed", error: { code: "WORKBENCH_CONFLICT" } });
    expect(qa.workflows.listDrafts()).toEqual([original]);
    const stored = await qa.store.readSection<Array<{ expiresAt: number }>>("workbench-skill-attachments", []);
    await qa.store.writeSection("workbench-skill-attachments", stored.map(item => ({ ...item, expiresAt: 1 })));
    expect(await call("import_workflow_attachment", args)).toMatchObject({ status: "failed", error: { code: "WORKBENCH_ATTACHMENT_NOT_FOUND" } });
  } finally { await qa.close(); }
});

it("缺失的 Agent 固定版本在预览和导入回执中保留，草稿可修复但不能发布", async () => {
  const qa = await createWorkbenchFixture();
  try {
    const session = qa.state.create({ modelId: "qa" });
    const base = createTestDraft(), definition = builtinNodeRegistry.get("agent")!;
    const config = { ...definition.createDefaultConfig(), agentProfileId: "missing-agent", agentVersionId: "missing-version" };
    const packageDraft: WorkflowDraft = { ...base, nodes: [base.nodes[0]!, {
      kind: "builtin", type: "agent", id: "review", version: definition.version, label: "复核", position: { x: 0, y: 80 }, config, ports: definition.createPorts(config),
    }, base.nodes[1]!], edges: [
      { id: "in", source: { nodeId: "start", portId: "out" }, target: { nodeId: "review", portId: "in" } },
      { id: "out", source: { nodeId: "review", portId: "result" }, target: { nodeId: "end", portId: "in" } },
    ] };
    const attachment = await qa.attachments.upload(session.id, { kind: "workflow", name: "missing-version.json", package: packageDraft });
    const diagnostic = { code: "agent.version-missing", location: expect.objectContaining({ nodeId: "review" }) };
    expect(await qa.attachments.previewWorkflow(session.id, attachment.id)).toMatchObject({ publishable: false, diagnostics: expect.arrayContaining([expect.objectContaining(diagnostic)]) });
    qa.state.begin(session.id, { turnId: "confirm", revision: 0, message: "导入待修复草稿" });
    const grant = qa.grants.open(session.id, "confirm");
    const saved = await qa.operations.call(grant.token, auth, { operationId: "import-missing", tool: "import_workflow_attachment", arguments: { attachmentId: attachment.id } });
    expect(saved).toMatchObject({ status: "succeeded", result: { publishable: false, diagnostics: expect.arrayContaining([expect.objectContaining(diagnostic)]) } });
    const [resource] = saved.resources;
    expect(qa.workflows.getDraft(resource!.id).nodes[1]).toMatchObject({ config });
    await expect(qa.workflows.publish(resource!.id, { expectedRevision: 0 })).rejects.toMatchObject({ code: "WORKFLOW_VALIDATION_FAILED" });
  } finally { await qa.close(); }
});
