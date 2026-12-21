import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { personalTenantId } from "../../../src/identity/organization-claims.js";
import { runWithTenant } from "../../../src/identity/tenant-context.js";
import { WorkflowDatabase } from "../../../src/storage/workflow-database.js";
import { WorkbenchRepository } from "../../../src/workbench/workbench.repository.js";
import { WorkbenchStateService } from "../../../src/workbench/workbench-state.service.js";

it("升级 v22 后隔离本地历史，并在离线备份恢复时保留各个人账号的归属与中断状态", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-personal-workbench-storage-"));
  const options = { workflowDataRoot: root };
  const local = new WorkflowDatabase(options);
  let personal: WorkflowDatabase | undefined;
  const as = (issuer: string, subject: string, operation: () => unknown) => runWithTenant({ issuer, subject, tenantId: personalTenantId(issuer, subject) }, operation);
  try {
    const localState = new WorkbenchStateService(new WorkbenchRepository(local));
    const previous = localState.create({ modelId: "qa", title: "旧本地对话" });
    local.database.exec("drop index workbench_sessions_tenant_page; alter table workbench_sessions drop column tenant_id; delete from schema_migrations where version=23");
    local.onModuleDestroy();
    personal = new WorkflowDatabase({ ...options, requireTenantContext: true });
    expect(personal.health().migrationVersion).toBe(23);
    const state = new WorkbenchStateService(new WorkbenchRepository(personal));
    const owner = { issuer: "https://id.example", subject: "same-subject" };
    let id = "";
    as(owner.issuer, owner.subject, () => {
      expect(state.list().items).toEqual([]);
      expect(() => state.get(previous.id)).toThrow(/不存在/);
      const chat = state.create({ modelId: "space-csv", title: "私有对话" });
      id = chat.id;
      state.begin(id, { revision: chat.revision, turnId: "first", message: "动作用例" });
    });
    for (const [issuer, subject] of [[owner.issuer, "other"], ["https://other.example", owner.subject]]) as(issuer, subject, () => {
      expect(state.list().items).toEqual([]);
      expect(() => state.events(id)).toThrow(/不存在/);
    });
    const backup = "personal-workbench.sqlite";
    await mkdir(personal.backupRoot);
    await personal.database.backup(join(personal.backupRoot, backup));
    as(owner.issuer, owner.subject, () => state.cancel(id, "first"));
    personal.onModuleDestroy();
    await WorkflowDatabase.restoreOffline(options, backup);
    personal = new WorkflowDatabase({ ...options, requireTenantContext: true });
    const restored = new WorkbenchStateService(new WorkbenchRepository(personal));
    expect(restored.recoverInterrupted()).toBe(1);
    expect(restored.recoverInterrupted()).toBe(0);
    as(owner.issuer, owner.subject, () => {
      expect(restored.get(id)).toMatchObject({ title: "私有对话", turns: [{ status: "interrupted", message: "动作用例" }] });
      expect(() => restored.get(previous.id)).toThrow(/不存在/);
    });
  } finally {
    local.onModuleDestroy(); personal?.onModuleDestroy();
    await rm(root, { recursive: true, force: true });
  }
});
