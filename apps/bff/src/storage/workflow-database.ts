import { migrateEvaluationRegressionSets } from "./migrations/evaluation-regression-sets.js";
import { migrateEvaluationSampling } from "./migrations/evaluation-sampling.js";
import { migrateEvaluations } from "./migrations/evaluations.js";
import { migrateWorkflowScheduleDispatches } from "./migrations/workflow-schedule-dispatches.js";
import { migrateSpaceWorkflowData } from "./migrations/space-workflow-data.js";
import { isLegacyAgentSpaceDatabase, migrateWorkspaceIntegration, workspaceIntegrationVersion } from "./migrations/workspace-integration.js";
import { migrateWorkbenchFiles } from "./migrations/workbench-files.js";
import { resolveWorkflowDataRoot } from "../config.js";
import { migrateOrganizationModelConnections } from "./migrations/organization-model-connections.js";
import { migrateModelInvocations } from "./migrations/model-invocations.js";
import { migrateOrganizationSessions } from "./migrations/organization-sessions.js";
import { migratePlatformSkillAudit } from "./migrations/platform-skill-audit.js";
import { migrateSkillLifecycle } from "./migrations/skill-lifecycle.js";
import { migrateOrganizationSkillDrafts } from "./migrations/organization-skill-drafts.js";
import { migrateOrganizationSkills } from "./migrations/organization-skills.js";
import { migrateSessionRetention } from "./migrations/session-retention.js";
import { migrateOrganizationAuthorization } from "./migrations/organization-authorization.js";
import { reconcilePreviewSkillMigrations } from "./migrations/preview-skill-migrations.js";
import { replaceWorkflowBackup } from "../workflows/workflow-backup.js";
import { Injectable, type OnModuleDestroy } from "@nestjs/common";
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { copyFile, mkdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { WorkflowStorageError } from "../workflows/workflows.errors.js";
import type { WorkflowStorageHealth } from "../workflows/workflows.types.js";
import { requireTenantContext } from "../identity/tenant-context.js";

export type WorkflowDatabaseOptions = {
  workflowDataRoot?: string;
  workflowDatabasePath?: string;
  requireTenantContext?: boolean;
};

const latestMigrationVersion = 35;

function readPragmaValue(row: unknown, key: string): string {
  if (!row || typeof row !== "object") return "";
  return String((row as Record<string, unknown>)[key] ?? "");
}

/** SQLite 连接、WAL、迁移、完整性检查和备份恢复边界。 */
@Injectable()
export class WorkflowDatabase implements OnModuleDestroy {
  readonly databasePath: string;
  readonly backupRoot: string;
  private connection: Database.Database;
  private restoring = false;

  constructor(private readonly options: WorkflowDatabaseOptions = {}) {
    const dataRoot = options.workflowDataRoot ?? resolveWorkflowDataRoot();
    this.databasePath = options.workflowDatabasePath ?? join(dataRoot, "workflows.sqlite");
    this.backupRoot = join(dataRoot, "backups");
    this.connection = this.open();
  }

  /** 返回已完成迁移且通过完整性检查的连接。 */
  get database(): Database.Database {
    return this.connection;
  }

  /** 显式部署边界；业务授权不能把 SaaS 中缺失上下文解释成本地调用。 */
  get isTenantScoped(): boolean { return this.options.requireTenantContext === true; }

  /** 当前产品数据归属；本地旧数据使用空命名空间，SaaS 必须来自已验证请求。 */
  tenantScope(): { issuer: string; tenantId: string } {
    if (!this.options.requireTenantContext) return { issuer: "", tenantId: "" };
    const { issuer, tenantId } = requireTenantContext();
    return { issuer, tenantId };
  }

  /** 返回 SQLite 健康信息。 */
  health(): WorkflowStorageHealth {
    const journalRows = this.connection.pragma("journal_mode", { simple: false }) as Array<Record<string, unknown>>;
    const journalMode = readPragmaValue(journalRows[0], "journal_mode");
    const migration = this.connection.prepare("select coalesce(max(version), 0) as version from schema_migrations").get() as { version: number };
    return {
      ok: true,
      journalMode,
      databasePath: this.databasePath,
      migrationVersion: migration.version,
    };
  }

  /** 使用 SQLite 在线备份创建一致快照。 */
  async backup(label = "manual"): Promise<string> {
    if (this.options.requireTenantContext) throw new WorkflowStorageError("共享 SaaS 数据库不支持租户请求执行整库备份。 ");
    if (this.databasePath === ":memory:") throw new WorkflowStorageError("内存数据库不支持备份。 ");
    await mkdir(this.backupRoot, { recursive: true });
    const safeLabel = label.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 40) || "manual";
    const fileName = `${Date.now()}-${safeLabel}.sqlite`;
    const destination = join(this.backupRoot, fileName);
    await this.connection.backup(destination);
    return fileName;
  }

  /** 只允许从受控备份目录恢复，并使用临时文件原子替换数据库。 */
  async restore(fileName: string): Promise<void> {
    if (this.options.requireTenantContext) throw new WorkflowStorageError("共享 SaaS 数据库不支持租户请求执行整库恢复。 ");
    if (this.restoring) throw new WorkflowStorageError("Workflow 数据库正在恢复中。");
    this.restoring = true;
    try {
      await replaceWorkflowBackup({
        databasePath: this.databasePath, backupRoot: this.backupRoot, fileName,
        validate: (path) => WorkflowDatabase.validateBackup(path),
        beforeReplace: () => { this.connection.pragma("wal_checkpoint(TRUNCATE)"); this.connection.close(); },
        afterReplace: () => { this.connection = this.open(); },
      });
    } finally { this.restoring = false; }
  }

  /** 离线修复入口，可用于原数据库已经损坏的情况；调用前必须停止 BFF。 */
  static async restoreOffline(options: WorkflowDatabaseOptions, fileName: string): Promise<void> {
    const dataRoot = options.workflowDataRoot ?? resolveWorkflowDataRoot();
    await mkdir(dataRoot, { recursive: true });
    await replaceWorkflowBackup({
      databasePath: options.workflowDatabasePath ?? join(dataRoot, "workflows.sqlite"),
      backupRoot: join(dataRoot, "backups"), fileName,
      validate: (path) => WorkflowDatabase.validateBackup(path),
    });
  }

  private static validateBackup(path: string): void {
    const candidate = new WorkflowDatabase({ workflowDatabasePath: path });
    try {
      // integrity_check 只验证 SQLite 结构；迁移号正确但业务表缺失也必须拒绝。
      const requiredSchema = [
        "select run_id,schedule_id,scheduled_at,status,message from workflow_schedule_dispatches limit 0",
        "select session_id,id,turn_id,content_json from workbench_files limit 0",
        "select hash,body_json from evaluation_datasets limit 0",
        "select id,name,dataset_hash,target_json,arms_json,scorer,created_at,cancel_requested,samples_per_case,source_evaluation_id,regression_version_id,gate_policy_json from evaluation_experiments limit 0",
        "select experiment_id,case_index,sample_index,arm,run_id,status,started_at,result_json from evaluation_tasks limit 0",
        "select id,name,revision,entries_json from evaluation_regression_sets limit 0",
        "select id,set_id,version,revision,entries_json,published_at from evaluation_regression_versions limit 0",
        "select session_id,id,turn_id,content_json from workbench_operations limit 0",
        "select id,revision,lifecycle,content_json from workbench_sessions limit 0",
        "select session_id,id,ordinal,content_json from workbench_turns limit 0",
        "select session_id,id,turn_id,content_json from workbench_tasks limit 0",
        "select session_id,sequence,content_json from workbench_events limit 0",
        "select id, revision, schema_version, name, summary, content_json, created_at, updated_at from workflow_drafts limit 0",
        "select id, workflow_id, version, schema_version, content_hash, created_by, release_notes, content_json, created_at from workflow_versions limit 0",
        "select id, version, name, summary, source_workflow_id, source_version_id, parameter_schema_json, content_json, created_at, updated_at from workflow_templates limit 0",
        "select issuer, tenant_id, id, workflow_id, version_id, content_hash, mode, status, input_json, output_json, error_json, node_instances_json, child_runs_json, waiting_json, definition_json, created_at, started_at, finished_at from workflow_runs limit 0",
        "select issuer, tenant_id, run_id, node_id, status, attempt, input_json, output_json, error_json, started_at, finished_at, duration_ms from workflow_node_runs limit 0",
        "select issuer, tenant_id, run_id, event_id, type, event_json, created_at from workflow_events limit 0",
        "select id, agent_profile_id, version, content_hash, name, description, snapshot_json, created_by, release_notes, created_at from agent_versions limit 0",
        "select issuer, tenant_id, id, revision, profile_json, created_at, updated_at from agent_profiles limit 0",
        "select initiated_by from workflow_runs limit 0",
        "select issuer, tenant_id, id, revision, reference, deleted_at from organization_model_connections limit 0",
        "select issuer, tenant_id, connection_id, reference, revision, config_json, created_at from organization_model_revisions limit 0",
        "select issuer, tenant_id, id, reference, charged_tokens, completion_json from organization_model_invocations limit 0",
        "select issuer,tenant_id,id,created_by,visibility,revision,agent_profile_id,agent_version_id,deleted_at,expires_at,memory_cleaned_at from organization_sessions limit 0",
        "select issuer,tenant_id,reference,skill_id,version,package_sha256,package_json,bytes,published_at,state,revision from organization_skill_versions limit 0",
        "select id,actor,action,reference,package_sha256,before_state,after_state,revision,created_at from platform_skill_audit limit 0",
        "select issuer, tenant_id, operation_id, subject, action, resource_type, resource_id, phase, detail_json, created_at from organization_audit_events limit 0",
        "select id,tenant_id,revision,lifecycle,content_json,created_at,updated_at from workbench_sessions limit 0",
        "select session_id,id,ordinal,content_json from workbench_turns limit 0",
        "select session_id,id,turn_id,content_json from workbench_tasks limit 0",
        "select session_id,sequence,content_json from workbench_events limit 0",
        "select session_id,id,turn_id,content_json from workbench_operations limit 0",
        "select issuer,id,owner,name,organization_id from agent_spaces limit 0",
        "select issuer,subject,session_id,space_id from agent_space_conversations limit 0",
        "select issuer,space_id,subject,role from agent_space_members limit 0",
        "select issuer,space_id,version_id,name,version from agent_space_agents limit 0",
        "select issuer,tenant_id,space_id,version_id from agent_space_workflows limit 0",
        "select issuer,space_id,id,subject,version_id,inputs,request_hash,status,output_id,delete_id,error,created_at,session_id,turn_id,requires_runner from agent_space_runs limit 0",
        "select issuer,space_id,id,name,csv,trashed,run_id,changed_by,workflow_run_id from agent_space_files limit 0",
        "select issuer,tenant_id,run_id,space_id,version_id,subject,input_ids,output_name,output_id,artifact_error,next_check_at,reconciled,requires_runner,invalidated from agent_space_workflow_data limit 0",
      ];
      for (const sql of requiredSchema) candidate.database.prepare(sql).all();
      if (candidate.database.prepare("PRAGMA foreign_key_check").all().length > 0) throw new WorkflowStorageError("备份包含不完整的外键引用。");
      candidate.database.pragma("wal_checkpoint(TRUNCATE)");
    }
    finally { candidate.onModuleDestroy(); }
  }

  onModuleDestroy(): void {
    if (this.connection.open) this.connection.close();
  }

  private open(): Database.Database {
    let database: Database.Database | undefined;
    try {
      if (this.databasePath !== ":memory:") mkdirSync(dirname(this.databasePath), { recursive: true });
      database = new Database(this.databasePath);
      database.pragma("foreign_keys = ON");
      database.pragma("busy_timeout = 5000");
      database.pragma("synchronous = NORMAL");
      this.assertIntegrity(database);
      const schema = database.prepare("select name from sqlite_schema where type = 'table' and name not like 'sqlite_%'").pluck().all();
      if (schema.length && !["workflow_drafts", "workflow_versions", "workflow_templates"].every(name => schema.includes(name)) && !isLegacyAgentSpaceDatabase(schema)) {
        throw new WorkflowStorageError("当前数据库缺少 Workflow 表，请使用已经升级的 Workflow 数据库。", { databasePath: this.databasePath });
      }
      database.pragma("journal_mode = WAL");
      this.migrate(database);
      return database;
    } catch (error) {
      if (database?.open) database.close();
      if (error instanceof WorkflowStorageError) throw error;
      throw new WorkflowStorageError("无法打开 Workflow SQLite 数据库；请检查文件权限或从备份恢复。", {
        databasePath: this.databasePath,
        cause: String(error),
      });
    }
  }

  private assertIntegrity(database: Database.Database): void {
    const result = database.pragma("integrity_check") as Array<Record<string, unknown>>;
    const message = String(result[0]?.integrity_check ?? "unknown");
    if (message !== "ok") {
      database.close();
      throw new WorkflowStorageError(`Workflow SQLite 完整性检查失败：${message}。请从最近备份恢复。`, {
        databasePath: this.databasePath,
      });
    }
  }

  private migrate(database: Database.Database): void {
    database.exec(`
      create table if not exists schema_migrations (
        version integer primary key,
        applied_at integer not null
      );
    `);
    const current = database.prepare("select coalesce(max(version), 0) as version from schema_migrations").get() as { version: number };
    if (current.version > latestMigrationVersion) throw new WorkflowStorageError(`不支持的 Workflow 数据库迁移版本：${current.version}。`);
    if (current.version < 1) {
      database.transaction(() => {
        database.exec(`
          create table workflow_drafts (
            id text primary key,
            revision integer not null,
            schema_version integer not null,
            name text not null,
            summary text not null,
            content_json text not null,
            created_at integer not null,
            updated_at integer not null
          );
          create index workflow_drafts_updated_at on workflow_drafts(updated_at desc);

          create table workflow_versions (
            id text primary key,
            workflow_id text not null,
            version integer not null,
            schema_version integer not null,
            content_hash text not null,
            created_by text not null,
            release_notes text not null,
            content_json text not null,
            created_at integer not null,
            unique(workflow_id, version)
          );
          create index workflow_versions_workflow on workflow_versions(workflow_id, version desc);

          create table workflow_templates (
            id text not null,
            version integer not null,
            name text not null,
            summary text not null,
            source_workflow_id text not null,
            source_version_id text not null,
            parameter_schema_json text not null,
            content_json text not null,
            created_at integer not null,
            updated_at integer not null,
            primary key(id, version)
          );
          create index workflow_templates_updated_at on workflow_templates(updated_at desc);
        `);
        database.prepare("insert into schema_migrations(version, applied_at) values (?, ?)").run(1, Date.now());
      })();
    }
    if (current.version < 2) {
      database.transaction(() => {
        database.exec(`
          create table workflow_runs (
            id text primary key,
            workflow_id text not null,
            version_id text,
            content_hash text,
            mode text not null,
            status text not null,
            input_json text not null,
            output_json text,
            error_json text,
            created_at integer not null,
            started_at integer,
            finished_at integer
          );
          create index workflow_runs_workflow_created on workflow_runs(workflow_id, created_at desc);
          create index workflow_runs_status_created on workflow_runs(status, created_at desc);

          create table workflow_node_runs (
            run_id text not null,
            node_id text not null,
            status text not null,
            attempt integer not null,
            input_json text,
            output_json text,
            error_json text,
            started_at integer,
            finished_at integer,
            duration_ms integer,
            primary key(run_id, node_id),
            foreign key(run_id) references workflow_runs(id) on delete cascade
          );
          create index workflow_node_runs_status on workflow_node_runs(run_id, status);

          create table workflow_events (
            run_id text not null,
            event_id integer not null,
            type text not null,
            event_json text not null,
            created_at integer not null,
            primary key(run_id, event_id),
            foreign key(run_id) references workflow_runs(id) on delete cascade
          );
          create index workflow_events_created on workflow_events(run_id, created_at);
        `);
        database.prepare("insert into schema_migrations(version, applied_at) values (?, ?)").run(2, Date.now());
      })();
    }
    if (current.version < 3) {
      database.transaction(() => {
        database.exec(`
          create table agent_versions (
            id text primary key,
            agent_profile_id text not null,
            version integer not null,
            content_hash text not null,
            name text not null,
            description text not null,
            snapshot_json text not null,
            created_by text not null,
            release_notes text not null,
            created_at integer not null,
            unique(agent_profile_id, version)
          );
          create index agent_versions_profile on agent_versions(agent_profile_id, version desc);
          create index agent_versions_created on agent_versions(created_at desc);

          create trigger agent_versions_immutable_update
          before update on agent_versions
          begin
            select raise(abort, 'agent_versions is immutable');
          end;

          create trigger agent_versions_immutable_delete
          before delete on agent_versions
          begin
            select raise(abort, 'agent_versions is immutable');
          end;
        `);
        database.prepare("insert into schema_migrations(version, applied_at) values (?, ?)").run(3, Date.now());
      })();
    }
    if (current.version < 4) {
      database.transaction(() => {
        database.prepare("insert into schema_migrations(version, applied_at) values (?, ?)").run(4, Date.now());
      })();
    }
    if (current.version < 5) {
      database.transaction(() => {
        database.exec(`
          alter table workflow_runs add column node_instances_json text;
          alter table workflow_runs add column child_runs_json text;
          alter table workflow_runs add column waiting_json text;
        `);
        database.prepare("insert into schema_migrations(version, applied_at) values (?, ?)").run(5, Date.now());
      })();
    }
    if (current.version < 6) {
      database.transaction(() => {
        database.exec("drop table if exists approval_requests;");
        database.prepare("insert into schema_migrations(version, applied_at) values (?, ?)").run(6, Date.now());
      })();
    }
    if (current.version < 7) {
      database.transaction(() => {
        // 旧主键与唯一键不含租户；重建表以允许各租户使用相同业务 ID 和版本号。
        database.exec(`
          create table workflow_drafts_next (
            issuer text not null default '', tenant_id text not null default '', id text not null,
            revision integer not null, schema_version integer not null, name text not null,
            summary text not null, content_json text not null, created_at integer not null, updated_at integer not null,
            primary key(issuer, tenant_id, id),
            check ((issuer = '') = (tenant_id = ''))
          );
          insert into workflow_drafts_next(id, revision, schema_version, name, summary, content_json, created_at, updated_at)
            select id, revision, schema_version, name, summary, content_json, created_at, updated_at from workflow_drafts;
          drop table workflow_drafts;
          alter table workflow_drafts_next rename to workflow_drafts;
          create index workflow_drafts_updated_at on workflow_drafts(issuer, tenant_id, updated_at desc);

          create table workflow_versions_next (
            issuer text not null default '', tenant_id text not null default '', id text not null,
            workflow_id text not null, version integer not null, schema_version integer not null,
            content_hash text not null, created_by text not null, release_notes text not null,
            content_json text not null, created_at integer not null,
            primary key(issuer, tenant_id, id), unique(issuer, tenant_id, workflow_id, version),
            check ((issuer = '') = (tenant_id = ''))
          );
          insert into workflow_versions_next(id, workflow_id, version, schema_version, content_hash, created_by, release_notes, content_json, created_at)
            select id, workflow_id, version, schema_version, content_hash, created_by, release_notes, content_json, created_at from workflow_versions;
          drop table workflow_versions;
          alter table workflow_versions_next rename to workflow_versions;
          create index workflow_versions_workflow on workflow_versions(issuer, tenant_id, workflow_id, version desc);
          create trigger workflow_versions_tenant_draft before insert on workflow_versions
            when new.issuer != '' and not exists (
              select 1 from workflow_drafts where issuer = new.issuer and tenant_id = new.tenant_id and id = new.workflow_id
            ) begin select raise(abort, 'tenant workflow draft is required'); end;

          create table workflow_templates_next (
            issuer text not null default '', tenant_id text not null default '', id text not null,
            version integer not null, name text not null, summary text not null,
            source_workflow_id text not null, source_version_id text not null,
            parameter_schema_json text not null, content_json text not null,
            created_at integer not null, updated_at integer not null,
            primary key(issuer, tenant_id, id, version),
            check ((issuer = '') = (tenant_id = ''))
          );
          insert into workflow_templates_next(id, version, name, summary, source_workflow_id, source_version_id, parameter_schema_json, content_json, created_at, updated_at)
            select id, version, name, summary, source_workflow_id, source_version_id, parameter_schema_json, content_json, created_at, updated_at from workflow_templates;
          drop table workflow_templates;
          alter table workflow_templates_next rename to workflow_templates;
          create index workflow_templates_updated_at on workflow_templates(issuer, tenant_id, updated_at desc);
          create trigger workflow_templates_tenant_version before insert on workflow_templates
            when new.issuer != '' and not exists (
              select 1 from workflow_versions where issuer = new.issuer and tenant_id = new.tenant_id
                and id = new.source_version_id and workflow_id = new.source_workflow_id
            ) begin select raise(abort, 'tenant workflow version is required'); end;

          create table agent_versions_next (
            issuer text not null default '', tenant_id text not null default '', id text not null,
            agent_profile_id text not null, version integer not null, content_hash text not null,
            name text not null, description text not null, snapshot_json text not null,
            created_by text not null, release_notes text not null, created_at integer not null,
            primary key(issuer, tenant_id, id), unique(issuer, tenant_id, agent_profile_id, version),
            check ((issuer = '') = (tenant_id = ''))
          );
          insert into agent_versions_next(id, agent_profile_id, version, content_hash, name, description, snapshot_json, created_by, release_notes, created_at)
            select id, agent_profile_id, version, content_hash, name, description, snapshot_json, created_by, release_notes, created_at from agent_versions;
          drop table agent_versions;
          alter table agent_versions_next rename to agent_versions;
          create index agent_versions_profile on agent_versions(issuer, tenant_id, agent_profile_id, version desc);
          create index agent_versions_created on agent_versions(issuer, tenant_id, created_at desc);
          create trigger agent_versions_immutable_update before update on agent_versions
            begin select raise(abort, 'agent_versions is immutable'); end;
          create trigger agent_versions_immutable_delete before delete on agent_versions
            begin select raise(abort, 'agent_versions is immutable'); end;
        `);
        database.prepare("insert into schema_migrations(version, applied_at) values (?, ?)").run(7, Date.now());
      })();
    }
    const runColumns = this.workflowRunColumns(database);
    // master 的旧 v8 只有展示快照，phase2 的 v8 才建立租户键。
    if (!runColumns.has("issuer") && !runColumns.has("definition_json")) database.exec("alter table workflow_runs add column definition_json text");
    if (!runColumns.has("issuer")) {
      database.transaction(() => {
        database.exec(`
          create table workflow_runs_next (
            issuer text not null default '', tenant_id text not null default '', id text not null,
            workflow_id text not null, version_id text, content_hash text, mode text not null,
            status text not null, input_json text not null, output_json text, error_json text,
            node_instances_json text, child_runs_json text, waiting_json text, definition_json text,
            created_at integer not null, started_at integer, finished_at integer,
            primary key(issuer, tenant_id, id), check ((issuer = '') = (tenant_id = ''))
          );
          insert into workflow_runs_next(id, workflow_id, version_id, content_hash, mode, status,
            input_json, output_json, error_json, node_instances_json, child_runs_json, waiting_json, definition_json,
            created_at, started_at, finished_at)
            select id, workflow_id, version_id, content_hash, mode, status,
              input_json, output_json, error_json, node_instances_json, child_runs_json, waiting_json, definition_json,
              created_at, started_at, finished_at from workflow_runs;

          create table workflow_node_runs_next (
            issuer text not null default '', tenant_id text not null default '', run_id text not null,
            node_id text not null, status text not null, attempt integer not null, input_json text,
            output_json text, error_json text, started_at integer, finished_at integer, duration_ms integer,
            primary key(issuer, tenant_id, run_id, node_id),
            foreign key(issuer, tenant_id, run_id) references workflow_runs_next(issuer, tenant_id, id) on delete cascade
          );
          insert into workflow_node_runs_next(run_id, node_id, status, attempt, input_json, output_json,
            error_json, started_at, finished_at, duration_ms)
            select run_id, node_id, status, attempt, input_json, output_json,
              error_json, started_at, finished_at, duration_ms from workflow_node_runs;

          create table workflow_events_next (
            issuer text not null default '', tenant_id text not null default '', run_id text not null,
            event_id integer not null, type text not null, event_json text not null, created_at integer not null,
            primary key(issuer, tenant_id, run_id, event_id),
            foreign key(issuer, tenant_id, run_id) references workflow_runs_next(issuer, tenant_id, id) on delete cascade
          );
          insert into workflow_events_next(run_id, event_id, type, event_json, created_at)
            select run_id, event_id, type, event_json, created_at from workflow_events;

          drop table workflow_node_runs;
          drop table workflow_events;
          drop table workflow_runs;
          alter table workflow_runs_next rename to workflow_runs;
          alter table workflow_node_runs_next rename to workflow_node_runs;
          alter table workflow_events_next rename to workflow_events;
          create index workflow_runs_workflow_created on workflow_runs(issuer, tenant_id, workflow_id, created_at desc);
          create index workflow_runs_status_created on workflow_runs(issuer, tenant_id, status, created_at desc);
          create index workflow_node_runs_status on workflow_node_runs(issuer, tenant_id, run_id, status);
          create index workflow_events_created on workflow_events(issuer, tenant_id, run_id, created_at);

          create table agent_profiles (
            issuer text not null, tenant_id text not null, id text not null,
            revision integer not null, profile_json text not null,
            created_at integer not null, updated_at integer not null,
            primary key(issuer, tenant_id, id),
            check (issuer <> '' and tenant_id <> ''), check (revision >= 0)
          );
          create index agent_profiles_updated_at on agent_profiles(issuer, tenant_id, updated_at desc);
          create trigger agent_versions_tenant_profile before insert on agent_versions
            when new.issuer != '' and not exists (
              select 1 from agent_profiles where issuer = new.issuer and tenant_id = new.tenant_id
                and id = new.agent_profile_id
            ) begin select raise(abort, 'tenant agent profile is required'); end;
        `);
        database.prepare("insert or ignore into schema_migrations(version, applied_at) values (?, ?)").run(8, Date.now());
      })();
    }
    if (current.version < 9) migrateOrganizationAuthorization(database);
    if (current.version < 10) migrateOrganizationModelConnections(database);
    if (current.version < 11) migrateModelInvocations(database);
    if (current.version < 12) migrateOrganizationSessions(database);
    if (current.version < 13) migrateSessionRetention(database);
    if (current.version < 14) migrateOrganizationSkills(database);
    if (current.version < 15) {
      database.transaction(() => {
        if (!this.workflowRunColumns(database).has("definition_json")) database.exec("alter table workflow_runs add column definition_json text");
        database.prepare("insert into schema_migrations(version, applied_at) values (?, ?)").run(15, Date.now());
      })();
    }
    const skillMigrationVersion = reconcilePreviewSkillMigrations(database);
    if (skillMigrationVersion < 16) migrateSkillLifecycle(database);
    if (skillMigrationVersion < 17) migratePlatformSkillAudit(database);
    if (current.version <= workspaceIntegrationVersion) migrateWorkspaceIntegration(database);
    if (current.version < 22) database.transaction(() => {
      database.exec(`alter table agent_space_runs add column session_id text references workbench_sessions(id);
        alter table agent_space_runs add column turn_id text;
        create unique index agent_space_runs_turn on agent_space_runs(session_id,turn_id) where session_id is not null;`);
      database.prepare("insert into schema_migrations values (?,?)").run(22, Date.now());
    }).immediate();
    if (current.version < 23) database.transaction(() => {
      database.exec(`alter table workbench_sessions add column tenant_id text not null default '';
        create index workbench_sessions_tenant_page on workbench_sessions(tenant_id,lifecycle,updated_at desc,id desc);`);
      database.prepare("insert into schema_migrations values (?,?)").run(23, Date.now());
    }).immediate();
    if (current.version < 24) database.transaction(() => {
      database.exec(`alter table agent_spaces add column organization_id text
          check (organization_id is null or (issuer <> '' and organization_id <> ''));
        create index agent_spaces_organization on agent_spaces(issuer,organization_id) where organization_id is not null;`);
      database.prepare("insert into schema_migrations values (?,?)").run(24, Date.now());
    }).immediate();
    if (current.version < 25) database.transaction(() => {
      database.exec("alter table agent_space_runs add column requires_runner integer not null default 0 check (requires_runner in (0,1))");
      database.prepare("insert into schema_migrations values (?,?)").run(25, Date.now());
    }).immediate();
    if (current.version < 26) database.transaction(() => {
      database.exec(`create unique index agent_spaces_tenant_key on agent_spaces(issuer,organization_id,id);
        create index workflow_versions_catalog on workflow_versions(issuer,tenant_id,created_at desc,id desc);
        create table agent_space_workflows (
          issuer text not null, tenant_id text not null, space_id text not null, version_id text not null,
          primary key (issuer,tenant_id,space_id,version_id),
          foreign key (issuer,tenant_id,space_id) references agent_spaces(issuer,organization_id,id),
          foreign key (issuer,tenant_id,version_id) references workflow_versions(issuer,tenant_id,id)
        );`);
      database.prepare("insert into schema_migrations values (?,?)").run(26, Date.now());
    }).immediate();
    if (current.version < 27) migrateSpaceWorkflowData(database);
    // 工作台预览版曾把附件记录为 v28，识别该版本并补做组织技能草稿迁移。
    const attachmentPreview = current.version === 28 && database.prepare(`
      select 1 from sqlite_schema where type='table' and name='workbench_files'
        and not exists(select 1 from sqlite_schema where type='trigger' and name='organization_skill_discard_references')
    `).get();
    if (current.version < 28 || attachmentPreview) migrateOrganizationSkillDrafts(database);
    if (current.version < 29) migrateWorkflowScheduleDispatches(database);
    if (current.version < 31) {
      // 两条分支的 v30 只包含其中一种表。补齐后用 v31 标识统一的数据库结构。
      migrateWorkbenchFiles(database);
      migrateEvaluations(database);
    }
    if (current.version < 32) migrateEvaluationSampling(database);
    if (current.version < 33) database.transaction(() => {
      database.exec("alter table evaluation_experiments add column source_evaluation_id text references evaluation_experiments(id)");
      database.prepare("insert into schema_migrations values (?,?)").run(33, Date.now());
    }).immediate();
    if (current.version < 34) migrateEvaluationRegressionSets(database);
    if (current.version < 35) database.transaction(() => {
      database.exec("alter table evaluation_experiments add column gate_policy_json text");
      database.prepare("insert into schema_migrations values (?,?)").run(35, Date.now());
    }).immediate();
    const after = database.prepare("select coalesce(max(version), 0) as version from schema_migrations").get() as { version: number };
    if (after.version !== latestMigrationVersion) throw new WorkflowStorageError(`不支持的 Workflow 数据库迁移版本：${after.version}。`);
  }
  private workflowRunColumns(database: Database.Database) {
    return new Set((database.pragma("table_info(workflow_runs)") as { name: string }[]).map(({ name }) => name));
  }

}
