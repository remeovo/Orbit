import Database from "better-sqlite3";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { migrateEvaluationSampling } from "../../../src/storage/migrations/evaluation-sampling.js";
import { migrateEvaluations } from "../../../src/storage/migrations/evaluations.js";
import { migrateOrganizationSkills } from "../../../src/storage/migrations/organization-skills.js";
import { WorkflowDatabase } from "../../../src/storage/workflow-database.js";
import { runWithTenant } from "../../../src/identity/tenant-context.js";
import { SqliteWorkflowsRepository } from "../../../src/workflows/sqlite-workflows.repository.js";
import { createTestDraft } from "../workflows/test-fixtures.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const value = await mkdtemp(join(tmpdir(), "orbit-workflows-db-"));
  roots.push(value);
  return value;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((value) => rm(value, { recursive: true, force: true })));
});

describe("WorkflowDatabase", () => {
  it("启用 WAL 并创建显式迁移表、Workflow 运行表和 AgentVersion，但不创建审批产品表", async () => {
    const database = new WorkflowDatabase({ workflowDataRoot: await root() });
    try {
      expect(database.health()).toMatchObject({ ok: true, journalMode: "wal", migrationVersion: 36 });
      const tables = database.database.prepare("select name from sqlite_master where type = 'table' order by name").all() as Array<{ name: string }>;
      expect(tables.map((item) => item.name)).toEqual(expect.arrayContaining([
        "schema_migrations", "workflow_regressions", "workflow_worker_jobs",
        "workflow_drafts",
        "workflow_versions",
        "workflow_templates",
        "workflow_runs",
        "workflow_node_runs",
        "workflow_events",
        "agent_versions",
        "workbench_sessions", "workbench_turns", "workbench_tasks", "workbench_events", "workbench_files",
        "evaluation_datasets", "evaluation_experiments", "evaluation_tasks",
      ]));
      expect(tables.map((item) => item.name)).not.toContain("approval_requests");
    } finally {
      database.onModuleDestroy();
    }
  });

  it.each(["agent-space", "workbench", "workbench-files"])("从 %s 的旧库升级并保留已有记录", async branch => {
    const workflowDataRoot = await root();
    const fixture = new WorkflowDatabase({ workflowDataRoot });
    const draft = new SqliteWorkflowsRepository(fixture).createDraft(createTestDraft());
    const db = fixture.database;
    db.exec("drop table evaluation_tasks; drop table evaluation_experiments; drop table evaluation_regression_versions; drop table evaluation_regression_sets; drop table evaluation_datasets; drop table workflow_schedule_dispatches; drop table agent_space_workflow_data; alter table agent_space_files drop column workflow_run_id; drop table agent_space_workflows; drop index agent_spaces_tenant_key; drop index workflow_versions_catalog; alter table agent_space_runs drop column requires_runner; drop index agent_spaces_organization; alter table agent_spaces drop column organization_id; drop index workbench_sessions_tenant_page; alter table workbench_sessions drop column tenant_id; drop index agent_space_runs_turn; alter table agent_space_runs drop column turn_id; alter table agent_space_runs drop column session_id; delete from schema_migrations where version>=21");
    if (branch === "agent-space") {
      db.exec(`drop table workbench_files; drop table workbench_operations; drop table workbench_events; drop table workbench_tasks;
        drop table workbench_turns; drop table workbench_sessions; delete from schema_migrations where version=20;
        alter table workflow_drafts rename to sop_drafts;
        alter table workflow_versions rename to sop_versions;
        alter table workflow_templates rename to sop_templates;
        insert into agent_spaces(issuer,id,owner,name) values ('','space','local','测试空间');
        insert into agent_space_conversations values ('','local','old-session','space');
        insert into agent_space_runs (issuer,space_id,id,subject,version_id,inputs,request_hash,status,output_id,created_at)
          values ('','space','run','local','version','[]','hash','succeeded','report',1);
        insert into agent_space_files (issuer,space_id,id,name,csv,run_id,changed_by)
          values ('','space','report','report.csv',x'3130','run','local');`);
    } else {
      db.exec(`drop table agent_space_files; drop table agent_space_runs; drop table agent_space_agents;
        drop table agent_space_conversations; drop table agent_space_members; drop table agent_spaces;
        insert into workbench_sessions values ('w1',0,'active','{"id":"w1"}',1,1);
        insert into workbench_turns values ('w1','t1',1,'{"message":"既有对话"}');
        insert into workbench_operations values ('w1','op','t1','{"status":"succeeded"}');`);
      if (branch === "workbench-files") db.exec(`insert into schema_migrations values (21,1);
        insert into workbench_files values ('w1','file','t1',1,'digest','需求.txt','{"id":"file"}');`);
      else db.exec("drop table workbench_files");
    }
    fixture.onModuleDestroy();
    for (const pass of ["upgrade", "restart"] as const) {
      const upgraded = new WorkflowDatabase({ workflowDataRoot });
      try {
        const db = upgraded.database;
        expect(upgraded.health().migrationVersion).toBe(36);
        expect(new SqliteWorkflowsRepository(upgraded).getDraft(draft.id)?.name).toBe(draft.name);
        expect(db.pragma("foreign_key_check")).toEqual([]);
        if (branch === "agent-space") {
          expect(db.prepare("select session_id,space_id from agent_space_conversations").get()).toEqual({ session_id: "old-session", space_id: "space" });
          expect(db.prepare("select csv,run_id from agent_space_files").get()).toEqual({ csv: Buffer.from("10"), run_id: "run" });
        } else {
          expect(db.prepare("select json_extract(content_json,'$.message') from workbench_turns").pluck().get()).toBe("既有对话");
          expect(db.prepare("select id from workbench_operations").pluck().get()).toBe("op");
          expect(db.prepare("select tenant_id from workbench_sessions where id='w1'").pluck().get()).toBe("");
          expect(db.prepare("select id,turn_id from workbench_files").all()).toEqual(branch === "workbench-files" ? [{ id: "file", turn_id: "t1" }] : []);
        }
        if (pass === "upgrade") await upgraded.restore(await upgraded.backup("upgraded"));
      } finally { upgraded.onModuleDestroy(); }
    }
  });

  it("从 v25 保留已有组织版本，Workflow 绑定只能引用同组织版本并在重启后保留", async () => {
    const workflowDataRoot = await root();
    const issuer = "https://identity.example";
    const fixture = new WorkflowDatabase({ workflowDataRoot, requireTenantContext: true });
    const repository = new SqliteWorkflowsRepository(fixture);
    const draft = createTestDraft("sales");
    const publish = (tenantId: string) => runWithTenant({ issuer, tenantId, subject: "owner" }, () => {
      repository.createDraft(draft);
      return repository.publishVersion({ schemaVersion: draft.schemaVersion, workflowId: draft.id,
        contentHash: "test-version", createdAt: draft.createdAt, createdBy: "owner", nodes: draft.nodes, edges: draft.edges });
    });
    const same = publish("alpha"), foreign = publish("beta");
    fixture.database.prepare("insert into agent_spaces(issuer,id,owner,name,organization_id) values (?,?,?,?,?)")
      .run(issuer, "space", "owner", "销售", "alpha");
    fixture.database.exec(`drop table evaluation_tasks; drop table evaluation_experiments; drop table evaluation_regression_versions; drop table evaluation_regression_sets; drop table evaluation_datasets; drop table workflow_schedule_dispatches; drop table agent_space_workflow_data; alter table agent_space_files drop column workflow_run_id; drop table agent_space_workflows; drop index agent_spaces_tenant_key;
      drop index workflow_versions_catalog; delete from schema_migrations where version>=26;`);
    fixture.onModuleDestroy();

    const database = new WorkflowDatabase({ workflowDataRoot, requireTenantContext: true });
    try {
      expect(database.health().migrationVersion).toBe(36);
      const write = database.database.prepare("insert into agent_space_workflows values (?,?,?,?)");
      expect(() => write.run(issuer, "alpha", "space", foreign.id)).toThrow(/FOREIGN KEY/);
      expect(() => write.run(issuer, "beta", "space", foreign.id)).toThrow(/FOREIGN KEY/);
      write.run(issuer, "alpha", "space", same.id);
    } finally { database.onModuleDestroy(); }
    const reopened = new WorkflowDatabase({ workflowDataRoot, requireTenantContext: true });
    try {
      expect(reopened.database.prepare("select version_id from agent_space_workflows").pluck().all()).toEqual([same.id]);
      expect(reopened.database.pragma("foreign_key_check")).toEqual([]);
    } finally { reopened.onModuleDestroy(); }
  });

  it.each([26, 27])("离线恢复 v%i 空间备份时升级并保留绑定、成员和 CSV", async version => {
    const workflowDataRoot = await root();
    const options = { workflowDataRoot, requireTenantContext: true };
    const database = new WorkflowDatabase(options);
    const actor = { issuer: "https://identity.example", tenantId: "team", subject: "owner" };
    const csv = Buffer.from("region,total\nEast,30\n");
    const backup = `space-v${version}.sqlite`;
    let versionId: string;
    try {
      versionId = runWithTenant(actor, () => {
        const repository = new SqliteWorkflowsRepository(database);
        const draft = repository.createDraft(createTestDraft("monthly-sales"));
        return repository.publishVersion({ schemaVersion: draft.schemaVersion, workflowId: draft.id,
          contentHash: "test-version", createdAt: draft.createdAt, createdBy: actor.subject, nodes: draft.nodes, edges: draft.edges }).id;
      });
      const db = database.database;
      db.prepare("insert into agent_spaces(issuer,id,owner,name,organization_id) values (?,?,?,?,?)")
        .run(actor.issuer, "space", actor.subject, "销售", actor.tenantId);
      db.prepare("insert into agent_space_members values (?,?,?,?)").run(actor.issuer, "space", "runner", "runner");
      db.prepare("insert into agent_space_workflows values (?,?,?,?)").run(actor.issuer, actor.tenantId, "space", versionId);
      db.prepare("insert into agent_space_files(issuer,space_id,id,name,csv,changed_by) values (?,?,?,?,?,?)")
        .run(actor.issuer, "space", "file", "sales.csv", csv, actor.subject);
      await mkdir(database.backupRoot, { recursive: true });
      await db.backup(join(database.backupRoot, backup));
    } finally { database.onModuleDestroy(); }

    const legacy = new Database(join(workflowDataRoot, "backups", backup));
    try {
      legacy.exec("drop table evaluation_tasks; drop table evaluation_experiments; drop table evaluation_regression_versions; drop table evaluation_regression_sets; drop table evaluation_datasets; drop table workflow_schedule_dispatches; drop table workbench_files; delete from schema_migrations where version >= 28;");
      if (version === 26) legacy.exec(`drop table agent_space_workflow_data;
        alter table agent_space_files drop column workflow_run_id;
        delete from schema_migrations where version=27;`);
      expect(legacy.prepare("select max(version) from schema_migrations").pluck().get()).toBe(version);
    } finally { legacy.close(); }

    await WorkflowDatabase.restoreOffline(options, backup);
    const restored = new WorkflowDatabase(options);
    try {
      const db = restored.database;
      expect(restored.health().migrationVersion).toBe(36);
      expect(db.prepare("select count(*) from workbench_files").pluck().get()).toBe(0);
      expect(db.prepare("select tenant_id,space_id,version_id from agent_space_workflows").get())
        .toEqual({ tenant_id: actor.tenantId, space_id: "space", version_id: versionId });
      expect(db.prepare("select subject,role from agent_space_members").get()).toEqual({ subject: "runner", role: "runner" });
      expect(db.prepare("select csv,workflow_run_id from agent_space_files").get()).toEqual({ csv, workflow_run_id: null });
      expect(db.pragma("foreign_key_check")).toEqual([]);
    } finally { restored.onModuleDestroy(); }
  });

  it.each([34, 35])("从评测分支 v%i 升级，保留固定回归版本和历史样本", async version => {
    const options = { workflowDataRoot: await root() };
    const fixture = new WorkflowDatabase(options);
    try {
      fixture.database.exec(`
        drop table if exists workflow_worker_jobs;
        drop table if exists workflow_regressions;
        ${version === 34 ? "alter table evaluation_experiments drop column gate_policy_json;" : ""}
        delete from schema_migrations where version > ${version};
        insert into evaluation_regression_sets values ('set','历史回归集',0,'[]');
        insert into evaluation_regression_versions values ('v1','set',1,0,'[]',1);
        insert into evaluation_datasets values ('hash','{}');
        insert into evaluation_experiments (id,name,dataset_hash,target_json,arms_json,scorer,created_at,regression_version_id)
          values ('report','历史评测','hash','{}','[]','json-assertions/v1',1,'v1');
        insert into evaluation_tasks (experiment_id,case_index,sample_index,arm,run_id,status,result_json)
          values ('report',0,1,'candidate','sample','passed','{"durationMs":10}');
        ${version === 35 ? "update evaluation_experiments set gate_policy_json = '{\"fixture\":true}';" : ""}`);
    } finally { fixture.onModuleDestroy(); }

    const upgraded = new WorkflowDatabase(options);
    try {
      expect(upgraded.health().migrationVersion).toBe(36);
      const db = upgraded.database;
      expect(db.prepare("select regression_version_id,gate_policy_json from evaluation_experiments").get())
        .toEqual({ regression_version_id: "v1", gate_policy_json: version === 35 ? '{"fixture":true}' : null });
      expect(db.prepare("select run_id,sample_index,result_json from evaluation_tasks").get())
        .toEqual({ run_id: "sample", sample_index: 1, result_json: '{"durationMs":10}' });
      expect(db.prepare("select count(*) from workflow_regressions").pluck().get()).toBe(0);
      expect(db.prepare("select archive_recovery_id from workflow_worker_jobs").all()).toEqual([]);
      expect(db.pragma("foreign_key_check")).toEqual([]);
    } finally { upgraded.onModuleDestroy(); }
  });

  it.each([28, 29, 30, 31])("升级 Workflow 分支的 v%i 数据库并保留原记录", async version => {
    const options = { workflowDataRoot: await root() };
    const fixture = new WorkflowDatabase(options);
    try {
      fixture.database.exec(`drop table evaluation_tasks; drop table evaluation_experiments;
        drop table evaluation_regression_versions; drop table evaluation_regression_sets; drop table evaluation_datasets;
        drop table workflow_worker_jobs; ${version < 31 ? "drop table workflow_regressions;" : ""}
        delete from schema_migrations where version > ${version};`);
      if (version === 28) {
        fixture.database.exec(`
          drop table workflow_schedule_dispatches;
          drop trigger organization_skill_discard_references;
          delete from schema_migrations where version = 29;
          insert into workbench_sessions (id, revision, lifecycle, content_json, created_at, updated_at)
            values ('preview', 0, 'active', '{}', 1, 1);
          insert into workbench_files (session_id, id, created_at, digest, name, content_json)
            values ('preview', 'attachment', 1, 'digest', '需求.txt', '{}');`);
      } else if (version === 29) {
        fixture.database.exec(`
          drop table workbench_files;
          insert into workflow_schedule_dispatches values ('run', 'schedule', 1, 'started', null);`);
      }
    } finally { fixture.onModuleDestroy(); }

    const upgraded = new WorkflowDatabase(options);
    try {
      const db = upgraded.database;
      expect(upgraded.health().migrationVersion).toBe(36);
      expect(db.prepare("select id from workbench_files").pluck().all()).toEqual(version === 28 ? ["attachment"] : []);
      expect(db.prepare("select run_id from workflow_schedule_dispatches").pluck().all()).toEqual(version === 29 ? ["run"] : []);
      expect(db.prepare("select name from sqlite_schema where type='trigger' and name='organization_skill_discard_references'").pluck().get())
        .toBe("organization_skill_discard_references");
      expect(db.pragma("foreign_key_check")).toEqual([]);
    } finally { upgraded.onModuleDestroy(); }
  });

  it.each(["attachments-v30", "evaluations-v30", "unified-v31", "sampling-v32"])("从 %s 备份升级并保留历史记录", async branch => {
    const options = { workflowDataRoot: await root() };
    const fixture = new WorkflowDatabase(options);
    const backup = await fixture.backup("legacy-v30");
    const legacy = new Database(join(fixture.backupRoot, backup));
    try {
      legacy.exec("drop table evaluation_tasks; drop table evaluation_experiments; drop table evaluation_regression_versions; drop table evaluation_regression_sets; drop table evaluation_datasets; delete from schema_migrations where version > 30");
      if (branch !== "attachments-v30") {
        migrateEvaluations(legacy);
        if (branch === "evaluations-v30") legacy.exec("drop table workbench_files; delete from schema_migrations where version = 31");
      }
      if (branch !== "evaluations-v30") legacy.exec(`
        insert into workbench_sessions (id, revision, lifecycle, content_json, created_at, updated_at)
          values ('session', 0, 'active', '{}', 1, 1);
        insert into workbench_files (session_id, id, created_at, digest, name, content_json)
          values ('session', 'file', 1, 'digest', '附件.txt', '{}');`);
      if (branch !== "attachments-v30") legacy.exec(`
        insert into evaluation_datasets values ('dataset', '{"name":"历史数据集","cases":[]}');
        insert into evaluation_experiments (id,name,dataset_hash,target_json,arms_json,scorer,created_at)
          values ('saved','历史评测','dataset','{}','[]','json-assertions/v1',1);
        insert into evaluation_tasks (experiment_id,case_index,arm,run_id,status,result_json)
          values ('saved',0,'candidate','run','passed','{"durationMs":10}');`);
      if (branch === "sampling-v32") {
        migrateEvaluationSampling(legacy);
        legacy.exec("update evaluation_experiments set samples_per_case = 2; update evaluation_tasks set sample_index = 1");
      }
    } finally { legacy.close(); fixture.onModuleDestroy(); }

    await WorkflowDatabase.restoreOffline(options, backup);
    const reopened = new WorkflowDatabase(options);
    try {
      expect(reopened.health().migrationVersion).toBe(36);
      const db = reopened.database;
      expect(db.prepare("select name from workbench_files").pluck().all()).toEqual(branch === "evaluations-v30" ? [] : ["附件.txt"]);
      expect(db.prepare("select name,samples_per_case,source_evaluation_id from evaluation_experiments").all()).toEqual(
        branch === "attachments-v30" ? [] : [{ name: "历史评测", samples_per_case: branch === "sampling-v32" ? 2 : 1, source_evaluation_id: null }]);
      expect(db.prepare("select run_id,sample_index,result_json from evaluation_tasks").all()).toEqual(
        branch === "attachments-v30" ? [] : [{ run_id: "run", sample_index: branch === "sampling-v32" ? 1 : 0, result_json: '{"durationMs":10}' }]);
      expect(db.pragma("foreign_key_check")).toEqual([]);
    } finally { reopened.onModuleDestroy(); }
  });

  it("在线备份和恢复保持草稿事务一致性", async () => {
    const database = new WorkflowDatabase({ workflowDataRoot: await root() });
    const repository = new SqliteWorkflowsRepository(database);
    try {
      const created = repository.createDraft(createTestDraft());
      const fileName = await database.backup("test");
      repository.updateDraft(created.id, 0, { ...created, name: "已修改" });
      expect(repository.getDraft(created.id)?.name).toBe("已修改");
      await database.restore(fileName);
      expect(repository.getDraft(created.id)?.name).toBe("测试工作流");
      expect(repository.getDraft(created.id)?.revision).toBe(0);
    } finally {
      database.onModuleDestroy();
    }
  });

  it("损坏数据库给出可读的恢复提示", async () => {
    const dataRoot = await root();
    await writeFile(join(dataRoot, "workflows.sqlite"), "not-a-sqlite-database", "utf8");
    expect(() => new WorkflowDatabase({ workflowDataRoot: dataRoot })).toThrow(/无法打开 Workflow SQLite 数据库|完整性检查失败/);
  });

  it("无效备份在替换前拒绝，原数据库保持可读写", async () => {
    const database = new WorkflowDatabase({ workflowDataRoot: await root() });
    const repository = new SqliteWorkflowsRepository(database);
    try {
      const draft = repository.createDraft(createTestDraft());
      await mkdir(database.backupRoot, { recursive: true });
      await writeFile(join(database.backupRoot, "invalid.sqlite"), "broken backup");
      await expect(database.restore("invalid.sqlite")).rejects.toThrow();
      expect(repository.getDraft(draft.id)?.name).toBe(draft.name);
      expect(repository.updateDraft(draft.id, 0, { ...draft, name: "仍可保存" }).name).toBe("仍可保存");
    } finally { database.onModuleDestroy(); }
  });

  it("SQLite 完整但缺少业务表的备份不能替换原库", async () => {
    const database = new WorkflowDatabase({ workflowDataRoot: await root() });
    const repository = new SqliteWorkflowsRepository(database);
    try {
      const draft = repository.createDraft(createTestDraft());
      const fileName = await database.backup("schema");
      const broken = new Database(join(database.backupRoot, fileName));
      try { broken.exec("drop table workflow_drafts"); } finally { broken.close(); }
      await expect(database.restore(fileName)).rejects.toThrow();
      expect(repository.getDraft(draft.id)?.name).toBe(draft.name);
    } finally { database.onModuleDestroy(); }
  });

  it("还原空间及产物，并拒绝当前版本缺少空间文件表的备份", async () => {
    const database = new WorkflowDatabase({ workflowDataRoot: await root() });
    try {
      database.database.prepare("insert into agent_spaces(issuer,id,owner,name) values (?,?,?,?)").run("issuer", "space", "owner", "销售");
      database.database.prepare(`insert into agent_space_runs
        (issuer, space_id, id, subject, version_id, inputs, request_hash, status, output_id, created_at)
        values ('issuer', 'space', 'run', 'owner', 'version', '[]', 'hash', 'succeeded', 'file', 1)`).run();
      const expected = Buffer.from("group,total\nEast,10\n");
      database.database.prepare(`insert into agent_space_files
        (issuer, space_id, id, name, csv, run_id, changed_by)
        values ('issuer', 'space', 'file', 'report.csv', ?, 'run', 'owner')`).run(expected);
      const snapshot = await database.backup("spaces");
      const broken = await database.backup("missing-files");
      const candidate = new Database(join(database.backupRoot, broken));
      try { candidate.exec("drop table agent_space_files"); } finally { candidate.close(); }
      await expect(database.restore(broken)).rejects.toThrow();
      database.database.prepare("update agent_space_files set trashed=1").run();
      await database.restore(snapshot);
      expect(database.database.prepare("select csv,trashed,run_id from agent_space_files").get())
        .toEqual({ csv: expected, trashed: 0, run_id: "run" });
    } finally { database.onModuleDestroy(); }
  });

  it("离线恢复可修复损坏的主库，无效备份不会替换损坏原件", async () => {
    const dataRoot = await root();
    const database = new WorkflowDatabase({ workflowDataRoot: dataRoot });
    const draft = new SqliteWorkflowsRepository(database).createDraft(createTestDraft());
    const fileName = await database.backup("offline");
    database.onModuleDestroy();
    await writeFile(join(dataRoot, "workflows.sqlite"), "corrupt original");
    await writeFile(join(dataRoot, "backups/invalid.sqlite"), "invalid backup");
    await expect(WorkflowDatabase.restoreOffline({ workflowDataRoot: dataRoot }, "invalid.sqlite")).rejects.toThrow();
    expect(await readFile(join(dataRoot, "workflows.sqlite"), "utf8")).toBe("corrupt original");
    await WorkflowDatabase.restoreOffline({ workflowDataRoot: dataRoot }, fileName);
    const restored = new WorkflowDatabase({ workflowDataRoot: dataRoot });
    try { expect(new SqliteWorkflowsRepository(restored).getDraft(draft.id)?.name).toBe(draft.name); }
    finally { restored.onModuleDestroy(); }
  });

  it("关闭并重新打开数据库后仍保留草稿", async () => {
    const dataRoot = await root();
    const first = new WorkflowDatabase({ workflowDataRoot: dataRoot });
    const created = new SqliteWorkflowsRepository(first).createDraft(createTestDraft("restart-workflow"));
    first.onModuleDestroy();

    const reopened = new WorkflowDatabase({ workflowDataRoot: dataRoot });
    try {
      expect(new SqliteWorkflowsRepository(reopened).getDraft(created.id)).toMatchObject({
        id: created.id,
        name: created.name,
        revision: 0,
      });
    } finally {
      reopened.onModuleDestroy();
    }
  });

  it("拒绝既有旧库并保留其中的数据", async () => {
    const file = join(await root(), "workflows.sqlite");
    const old = new Database(file);
    old.exec("create table sop_drafts (id text); insert into sop_drafts values ('existing');");
    old.close();
    expect(() => new WorkflowDatabase({ workflowDatabasePath: file })).toThrow(/缺少 Workflow 表/);
    const unchanged = new Database(file, { readonly: true });
    try {
      expect(unchanged.prepare("select id from sop_drafts").pluck().all()).toEqual(["existing"]);
      expect(unchanged.prepare("select name from sqlite_schema where type = 'table'").pluck().all()).toEqual(["sop_drafts"]);
    } finally { unchanged.close(); }
  });

  it.each(["master v15", "M4 v15", "M4 v16"])("从 %s 保留技能、审计和运行数据", async (schema) => {
    const workflowDataRoot = await root();
    const legacy = new WorkflowDatabase({ workflowDataRoot });
    try {
      const db = legacy.database;
      db.exec(`drop table evaluation_tasks; drop table evaluation_experiments; drop table evaluation_regression_versions; drop table evaluation_regression_sets; drop table evaluation_datasets; drop table workflow_schedule_dispatches; drop table agent_space_workflow_data; alter table agent_space_files drop column workflow_run_id; drop table agent_space_workflows; drop index workflow_versions_catalog;
        drop table agent_space_files; drop table agent_space_runs; drop table agent_space_agents;
        drop table agent_space_conversations; drop table agent_space_members; drop table agent_spaces;`);
      db.exec(`drop table workbench_files; drop table workbench_operations; drop table workbench_events; drop table workbench_tasks;
        drop table workbench_turns; drop table workbench_sessions;
        drop table workflow_worker_jobs; delete from schema_migrations where version>=18;`);
      if (schema === "master v15") {
        db.exec(`drop table platform_skill_audit;
          drop table organization_skill_versions;
          delete from schema_migrations where version in (14, 16, 17);`);
        migrateOrganizationSkills(db);
      } else {
        db.exec(`alter table workflow_runs drop column definition_json;
          delete from schema_migrations where version = 15;
          update schema_migrations set version = 15 where version = 16;
          update schema_migrations set version = 16 where version = 17;`);
        if (schema === "M4 v15") {
          db.exec(`drop table platform_skill_audit;
            delete from schema_migrations where version = 16;`);
        } else {
          db.exec(`insert into platform_skill_audit values
            ('audit', 'operator', 'disable', 'skill-ref', '${"a".repeat(64)}', 'active', 'disabled', 1, 3);`);
        }
      }
      db.prepare(`insert into organization_skill_versions
        (issuer,tenant_id,reference,skill_id,version,name,package_sha256,package_json,bytes,created_by,created_at,published_at)
        values ('','','skill-ref','guide','1.0.0','Guide',?,'{"files":[]}',12,'operator',1,2)`).run("a".repeat(64));
      db.exec(`insert into workflow_runs (id,workflow_id,mode,status,input_json,created_at)
        values ('run','workflow','draft','succeeded','{}',1);`);
      if (schema === "master v15") {
        db.exec(`update workflow_runs set definition_json='{"nodes":[]}' where id='run';`);
      } else {
        db.exec("update organization_skill_versions set state='disabled', revision=1");
      }
    } finally { legacy.onModuleDestroy(); }

    const upgraded = new WorkflowDatabase({ workflowDataRoot });
    try {
      const db = upgraded.database;
      expect(upgraded.health().migrationVersion).toBe(36);
      expect(db.prepare("select version from schema_migrations where version >= 15 order by version").pluck().all())
        .toEqual([15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36]);
      expect(db.prepare("select count(*) from workbench_sessions").pluck().get()).toBe(0);
      expect(db.prepare("pragma foreign_key_check").all()).toEqual([]);
      expect(db.prepare("select state,revision,package_json from organization_skill_versions where reference='skill-ref'").get())
        .toEqual({ state: schema === "master v15" ? "active" : "disabled", revision: schema === "master v15" ? 0 : 1, package_json: '{"files":[]}' });
      expect(db.prepare("select definition_json from workflow_runs where id='run'").pluck().get())
        .toBe(schema === "master v15" ? '{"nodes":[]}' : null);
      expect(db.prepare("select actor from platform_skill_audit").pluck().all())
        .toEqual(schema === "M4 v16" ? ["operator"] : []);
    } finally { upgraded.onModuleDestroy(); }
  });

  it("从 v6 迁移时保留旧数据在本地命名空间，并允许租户使用相同 ID", async () => {
    const dataRoot = await root();
    const path = join(dataRoot, "workflows.sqlite");
    const legacy = new Database(path);
    try {
      legacy.exec(`
        create table schema_migrations(version integer primary key, applied_at integer not null);
        insert into schema_migrations values(6, 1);
        create table workflow_drafts(id text primary key, revision integer not null, schema_version integer not null,
          name text not null, summary text not null, content_json text not null, created_at integer not null, updated_at integer not null);
        create table workflow_versions(id text primary key, workflow_id text not null, version integer not null,
          schema_version integer not null, content_hash text not null, created_by text not null, release_notes text not null,
          content_json text not null, created_at integer not null, unique(workflow_id, version));
        create table workflow_templates(id text not null, version integer not null, name text not null, summary text not null,
          source_workflow_id text not null, source_version_id text not null, parameter_schema_json text not null,
          content_json text not null, created_at integer not null, updated_at integer not null, primary key(id, version));
        create table agent_versions(id text primary key, agent_profile_id text not null, version integer not null,
          content_hash text not null, name text not null, description text not null, snapshot_json text not null,
          created_by text not null, release_notes text not null, created_at integer not null, unique(agent_profile_id, version));
        create table workflow_runs(id text primary key, workflow_id text not null, version_id text,
          content_hash text, mode text not null, status text not null, input_json text not null,
          output_json text, error_json text, created_at integer not null, started_at integer,
          finished_at integer, node_instances_json text, child_runs_json text, waiting_json text);
        create table workflow_node_runs(run_id text not null, node_id text not null, status text not null,
          attempt integer not null, input_json text, output_json text, error_json text,
          started_at integer, finished_at integer, duration_ms integer, primary key(run_id, node_id),
          foreign key(run_id) references workflow_runs(id) on delete cascade);
        create table workflow_events(run_id text not null, event_id integer not null, type text not null,
          event_json text not null, created_at integer not null, primary key(run_id, event_id),
          foreign key(run_id) references workflow_runs(id) on delete cascade);
        insert into workflow_drafts values('same-id', 0, 2, '旧草稿', '', '{}', 1, 1);
        insert into workflow_versions values('same-version', 'same-id', 1, 2, 'hash', 'old', '', '{}', 1);
        insert into workflow_templates values('same-template', 1, '旧模板', '', 'same-id', 'same-version', '{}', '{}', 1, 1);
        insert into agent_versions values('same-agent', 'same-profile', 1, 'hash', '旧 Agent', '', '{}', 'old', '', 1);
        insert into workflow_runs(id, workflow_id, mode, status, input_json, created_at)
          values('same-run', 'same-id', 'draft', 'succeeded', '{}', 1);
        insert into workflow_node_runs(run_id, node_id, status, attempt)
          values('same-run', 'node-1', 'succeeded', 1);
        insert into workflow_events values('same-run', 1, 'run.status', '{}', 1);
      `);
    } finally { legacy.close(); }
    const database = new WorkflowDatabase({ workflowDataRoot: dataRoot, requireTenantContext: true });
    try {
      expect(database.health().migrationVersion).toBe(36);
      for (const table of ["workflow_drafts", "workflow_versions", "workflow_templates", "agent_versions"]) {
        const row = database.database.prepare(`select issuer, tenant_id from ${table}`).get() as { issuer: string; tenant_id: string };
        expect(row).toEqual({ issuer: "", tenant_id: "" });
      }
      for (const table of ["workflow_runs", "workflow_node_runs", "workflow_events"]) {
        expect(database.database.prepare(`select issuer, tenant_id from ${table}`).get())
          .toEqual({ issuer: "", tenant_id: "" });
      }
      expect(database.database.prepare("pragma foreign_key_check").all()).toEqual([]);
      expect(database.database.prepare("select initiated_by from workflow_runs").get()).toEqual({ initiated_by: null });
      database.database.prepare(`insert into workflow_drafts
        (issuer, tenant_id, id, revision, schema_version, name, summary, content_json, created_at, updated_at)
        values (?, ?, 'same-id', 0, 2, '租户草稿', '', '{}', 1, 1)`).run("issuer", "org-a");
      expect(database.database.prepare("select count(*) as count from workflow_drafts where id = 'same-id'").get())
        .toEqual({ count: 2 });
      expect(() => database.database.prepare(`insert into workflow_versions
        (issuer, tenant_id, id, workflow_id, version, schema_version, content_hash, created_by, release_notes, content_json, created_at)
        values ('issuer', 'org-b', 'new-version', 'same-id', 1, 2, 'hash', 'user', '', '{}', 1)`).run())
        .toThrow(/tenant workflow draft/i);
      expect(() => database.database.prepare(`insert into workflow_templates
        (issuer, tenant_id, id, version, name, summary, source_workflow_id, source_version_id,
          parameter_schema_json, content_json, created_at, updated_at)
        values ('issuer', 'org-a', 'new-template', 1, 'test', '', 'same-id', 'same-version', '{}', '{}', 1, 1)`).run())
        .toThrow(/tenant workflow version/i);
      await expect(database.backup()).rejects.toThrow(/共享 SaaS/);
      await expect(database.restore("anything.sqlite")).rejects.toThrow(/共享 SaaS/);
    } finally { database.onModuleDestroy(); }
  });
});
