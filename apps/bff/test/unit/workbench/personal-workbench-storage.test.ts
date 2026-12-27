import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { AgentSpaceAccess } from "../../../src/agent-spaces/agent-space-access.js";
import { AgentSpaceFiles } from "../../../src/agent-spaces/agent-space-files.js";
import { createAgentSpace } from "../../../src/agent-spaces/agent-space-catalog.js";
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
    local.database.exec(`drop table evaluation_tasks; drop table evaluation_experiments; drop table evaluation_regression_versions; drop table evaluation_regression_sets; drop table evaluation_datasets; drop table workflow_schedule_dispatches; drop table agent_space_workflow_data; alter table agent_space_files drop column workflow_run_id; drop table agent_space_workflows; drop index agent_spaces_tenant_key; drop index workflow_versions_catalog; alter table agent_space_runs drop column requires_runner; drop index agent_spaces_organization; alter table agent_spaces drop column organization_id;
      drop index workbench_sessions_tenant_page; alter table workbench_sessions drop column tenant_id;
      drop table workflow_worker_jobs; delete from schema_migrations where version>=23;`);
    local.onModuleDestroy();
    personal = new WorkflowDatabase({ ...options, requireTenantContext: true });
    expect(personal.health().migrationVersion).toBe(36);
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

it("v23 个人空间、文件和对话经 v26 升级后仍可按原权限访问", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-organization-space-migration-"));
  const options = { workflowDataRoot: root, requireTenantContext: true };
  const issuer = "https://id.example", subject = "owner";
  const tenant = { issuer, subject, tenantId: personalTenantId(issuer, subject) };
  let database = new WorkflowDatabase(options);
  try {
    const state = new WorkbenchStateService(new WorkbenchRepository(database, new AgentSpaceAccess(database)));
    const space = createAgentSpace(database.database, issuer, subject, { name: "v23 个人空间" });
    const chat = runWithTenant(tenant, () => state.create({ workspaceId: space.id, modelId: "space-csv", title: "旧对话" }));
    const csv = "group,total\nEast,10\n";
    const file = runWithTenant(tenant, () => {
      const access = new AgentSpaceAccess(database);
      return new AgentSpaceFiles(database, access).upload(space.id, { name: "sales.csv", csv });
    });
    database.database.exec(`drop table evaluation_tasks; drop table evaluation_experiments; drop table evaluation_regression_versions; drop table evaluation_regression_sets; drop table evaluation_datasets; drop table workflow_schedule_dispatches; drop table agent_space_workflow_data; alter table agent_space_files drop column workflow_run_id; drop table agent_space_workflows; drop index agent_spaces_tenant_key; drop index workflow_versions_catalog; alter table agent_space_runs drop column requires_runner; drop index agent_spaces_organization; alter table agent_spaces drop column organization_id;
      delete from schema_migrations where version>=24;`);
    database.onModuleDestroy();
    database = new WorkflowDatabase(options);
    expect(database.health().migrationVersion).toBe(36);
    expect(database.database.prepare("select organization_id from agent_spaces where id=?").pluck().get(space.id)).toBeNull();
    runWithTenant(tenant, () => {
      const access = new AgentSpaceAccess(database);
      const authorized = access.require(space.id, "read");
      expect(authorized.role).toBe("owner");
      expect(new AgentSpaceFiles(database, access).read(authorized, file.id).csv.toString()).toBe(csv);
      expect(new WorkbenchStateService(new WorkbenchRepository(database, access)).get(chat.id)).toMatchObject({ title: "旧对话", workspaceId: space.id });
    });
  } finally {
    database.onModuleDestroy();
    await rm(root, { recursive: true, force: true });
  }
});
