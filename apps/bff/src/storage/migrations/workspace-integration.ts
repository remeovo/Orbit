import type Database from "better-sqlite3";
import { migrateAgentSpaces } from "./agent-spaces.js";
import { migrateAgentSpaceConversations } from "./agent-space-conversations.js";
import { migrateWorkbench } from "./workbench.js";
import { migrateWorkbenchOperations } from "./workbench-operations.js";
import { WorkflowStorageError } from "../../workflows/workflows.errors.js";

const spaceTables = ["agent_spaces", "agent_space_members", "agent_space_agents", "agent_space_runs", "agent_space_files"];
const workbenchTables = ["workbench_sessions", "workbench_turns", "workbench_tasks", "workbench_events"];
const workflowTables = ["drafts", "versions", "templates"];
export const workspaceIntegrationVersion = 21;

/** 旧分支重复使用 18、19，以实际表判断归属，已有数据只做表名升级。 */
export function migrateWorkspaceIntegration(db: Database.Database) {
  db.transaction(() => {
    const current = db.prepare("select coalesce(max(version), 0) from schema_migrations").pluck().get() as number;
    const tables = new Set(db.prepare("select name from sqlite_schema where type='table'").pluck().all());
    const hasGroup = (names: string[]) => {
      const present = names.filter(name => tables.has(name)).length;
      if (present && present !== names.length) throw new WorkflowStorageError(`数据库缺少配套数据表：${names.filter(name => !tables.has(name)).join(", ")}。`);
      return present > 0;
    };
    const hasSpaces = hasGroup(spaceTables);
    const hasWorkbench = hasGroup(workbenchTables);
    const hasConversations = tables.has("agent_space_conversations");
    const hasOperations = tables.has("workbench_operations");
    if (current === workspaceIntegrationVersion) {
      if (hasSpaces && hasWorkbench && hasConversations && hasOperations) return;
      // 旧工作台的 v21 用于消息附件。同版没有空间表，v28 会继续使用已有附件索引。
      if (hasSpaces || !hasWorkbench || !hasOperations || !tables.has("workbench_files")) {
        throw new WorkflowStorageError("数据库缺少工作区或主会话表。");
      }
    }
    if (current > workspaceIntegrationVersion || (current >= 18 && !hasSpaces && !hasWorkbench)
      || (hasConversations && !hasSpaces) || (hasOperations && !hasWorkbench)) {
      throw new WorkflowStorageError(`无法识别数据库迁移版本 ${current} 的工作区或主会话表。`);
    }
    if (hasSpaces && current >= 18 && current < 20 && workflowTables.every(name => tables.has(`sop_${name}`))) {
      if (workflowTables.some(name => tables.has(`workflow_${name}`))) throw new WorkflowStorageError("旧 SOP 表与 Workflow 表同时存在。");
      for (const name of workflowTables) db.exec(`alter table sop_${name} rename to workflow_${name}`);
    }
    if (!hasSpaces) migrateAgentSpaces(db);
    if (!hasConversations) migrateAgentSpaceConversations(db);
    if (!hasWorkbench) migrateWorkbench(db);
    if (!hasOperations) migrateWorkbenchOperations(db);
    const mark = db.prepare("insert or ignore into schema_migrations(version,applied_at) values (?,?)");
    for (const version of [18, 19, 20, workspaceIntegrationVersion]) mark.run(version, Date.now());
  }).immediate();
}

/** 只有 Agent 空间分支的完整旧表才允许进入自动升级。 */
export function isLegacyAgentSpaceDatabase(tables: unknown[]) {
  return workflowTables.every(name => tables.includes(`sop_${name}`)) && tables.includes("schema_migrations")
    && spaceTables.every(name => tables.includes(name));
}
