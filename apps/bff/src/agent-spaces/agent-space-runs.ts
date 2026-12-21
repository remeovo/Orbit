import { requireOrganizationPermission } from "../identity/organization-authorization.js";
import { invalidateUnauthorizedSpaceRuns } from "./agent-space-run-invalidation.js";
import { createHash } from "node:crypto";
import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import type { AgentSpaceExecution, AgentSpaceExecutionResult, AgentSpaceRun, AgentSpaceRunSelection } from "@orbit/runtime-contracts";
import { AGENT_VERSION_REPOSITORY, type AgentVersionRepository } from "../agents/agent-version.repository.js";
import { personalTenantId } from "../identity/organization-claims.js";
import { runWithTenant } from "../identity/tenant-context.js";
import { AgentProxyService } from "../runtime-connection/agent-proxy.service.js";
import { WorkflowDatabase } from "../storage/workflow-database.js";
import { AgentSpaceAccess, AgentSpaceError } from "./agent-space-access.js";
import { AgentSpaceFiles } from "./agent-space-files.js";
import { spaceCsv, spaceText } from "./agent-space-input.js";

type RunRow = Omit<AgentSpaceRun, "inputIds"> & { inputs: string };
type SpaceConversation = { sessionId: string; turnId: string; signal: AbortSignal; organizationAuthorized?: () => boolean };
const runFields = "id,subject,version_id as versionId,inputs,status,output_id as outputId,delete_id as deleteId,error,session_id as sessionId,turn_id as turnId";

/** 执行记录与产物在空间内提交。代理仅持有 Owner 已绑定的发布版本。 */
@Injectable()
export class AgentSpaceRuns implements OnModuleInit, OnModuleDestroy {
  private readonly shutdown = new AbortController();

  constructor(@Inject(WorkflowDatabase) private readonly storage: WorkflowDatabase,
    @Inject(AGENT_VERSION_REPOSITORY) private readonly versions: AgentVersionRepository,
    @Inject(AgentSpaceAccess) private readonly access: AgentSpaceAccess,
    @Inject(AgentSpaceFiles) private readonly files: AgentSpaceFiles,
    @Inject(AgentProxyService) private readonly proxy: AgentProxyService) {}

  private visibleTo(run: AgentSpaceRun, subject: string): AgentSpaceRun {
    return run.subject === subject ? run : { ...run, sessionId: null, turnId: null };
  }

  onModuleInit() {
    this.storage.database.prepare("update agent_space_runs set status='failed',error='SPACE_RUN_INTERRUPTED' where status='running'").run();
  }

  onModuleDestroy() {
    this.shutdown.abort();
  }

  list(issuer: string, spaceId: string, subject: string): AgentSpaceRun[] {
    const rows = this.storage.database.prepare("select " + runFields + " from agent_space_runs where issuer=? and space_id=? order by rowid desc limit 50")
      .all(issuer, spaceId) as RunRow[];
    return rows.map(({ inputs, ...row }) => this.visibleTo({ ...row, inputIds: JSON.parse(inputs) }, subject));
  }

  /** 个人空间原有 API 保持后台执行。 */
  startPersonal(spaceId: string, input: Record<string, unknown>) {
    if (!this.storage.isTenantScoped) throw new AgentSpaceError(403, "SPACE_CHAT_REQUIRED", "请从工作区主对话发起运行。");
    return this.start(spaceId, input);
  }

  /** 主会话绑定唯一运行记录，取消时中止代理与产物提交。 */
  startFromConversation(spaceId: string, input: AgentSpaceRunSelection & { task: string; requestId: string },
    conversation: SpaceConversation) {
    return this.start(spaceId, input, conversation);
  }

  private async start(spaceId: string, input: Record<string, unknown>, conversation?: SpaceConversation) {
    conversation?.signal.throwIfAborted();
    const organizationAuthorized = conversation?.organizationAuthorized;
    if (organizationAuthorized) {
      requireOrganizationPermission("model.use");
      if (!organizationAuthorized()) throw new AgentSpaceError(403, "SPACE_PERMISSION_DENIED", "组织会话授权已失效。");
    }
    const space = this.access.require(spaceId, "run", Boolean(organizationAuthorized));
    const { issuer, subject } = space.actor;
    const versionId = spaceText(input.versionId, 64);
    const task = spaceText(input.task, 500);
    const runId = spaceText(input.requestId, 36);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(runId)) {
      throw new AgentSpaceError(400, "SPACE_REQUEST_ID_INVALID", "运行请求 ID 无效。");
    }
    if (!Array.isArray(input.inputIds) || input.inputIds.length < 1 || input.inputIds.length > 2
      || new Set(input.inputIds).size !== input.inputIds.length) {
      throw new AgentSpaceError(400, "SPACE_RUN_INPUT_INVALID", "请选择一份或两份不同的 CSV。");
    }
    const inputIds = input.inputIds.map(id => spaceText(id, 64));
    const db = this.storage.database;
    const args = [issuer, spaceId];
    const requestHash = createHash("sha256").update(JSON.stringify({ versionId, task, inputIds })).digest("hex");
    const existing = db.prepare("select subject,request_hash from agent_space_runs where issuer=? and space_id=? and id=?")
      .get(...args, runId) as { subject: string; request_hash: string } | undefined;
    if (existing) {
      if (existing.subject !== subject || existing.request_hash !== requestHash) {
        throw new AgentSpaceError(409, "SPACE_REQUEST_ID_CONFLICT", "请求 ID 已用于另一项运行。");
      }
      return this.get(issuer, spaceId, runId);
    }
    if (!db.prepare("select 1 from agent_space_agents where issuer=? and space_id=? and version_id=?").get(...args, versionId)) {
      throw new AgentSpaceError(404, "SPACE_AGENT_NOT_FOUND", "该 Agent 发布版本尚未加入空间。");
    }
    const executor = this.executionTenant(space);
    const version = executor ? runWithTenant(executor, () => this.versions.getById(versionId)) : this.versions.getById(versionId);
    if (!version?.modelId) throw new AgentSpaceError(404, "SPACE_AGENT_NOT_FOUND", "Agent 发布版本不可用。");
    const files = inputIds.map(id => {
      const file = this.files.read(space, id);
      return { id, csv: file.csv.toString("utf8"), generated: file.runId !== null || file.workflowRunId !== null };
    });
    db.transaction(() => {
      const active = db.prepare("select issuer,space_id from agent_space_runs where status='running' limit 10").all() as { issuer: string; space_id: string }[];
      if (active.length >= 10 || active.some(row => row.issuer === issuer && row.space_id === spaceId)) {
        throw new AgentSpaceError(429, "SPACE_RUN_LIMIT", "运行容量已满，请稍后再试。");
      }
      db.prepare("insert into agent_space_runs(issuer,space_id,id,subject,version_id,inputs,request_hash,status,created_at,session_id,turn_id,requires_runner) values(?,?,?,?,?,?,?,'running',?,?,?,?)")
        .run(...args, runId, subject, versionId, JSON.stringify(inputIds), requestHash, Date.now(), conversation?.sessionId ?? null, conversation?.turnId ?? null, Number(Boolean(space.organizationId) && space.role !== "owner"));
    }).immediate();
    const body: AgentSpaceExecution = { runId, reference: version.modelId, instructions: version.instructions, task, files };
    if (conversation) {
      await this.execute(space, versionId, body, conversation);
      return this.get(issuer, spaceId, runId);
    }
    void this.execute(space, versionId, body).catch(() => console.error("Agent space run outcome could not be recorded", { runId }));
    return this.get(issuer, spaceId, runId);
  }

  private executionTenant(space: ReturnType<AgentSpaceAccess["require"]>) {
    if (!this.storage.isTenantScoped) return undefined;
    return space.organizationId ? space.actor : { issuer: space.actor.issuer, subject: space.owner, tenantId: personalTenantId(space.actor.issuer, space.owner) };
  }

  private async execute(space: ReturnType<AgentSpaceAccess["require"]>, versionId: string, body: AgentSpaceExecution, conversation?: SpaceConversation) {
    const turnSignal = conversation?.signal;
    const { id: spaceId, actor: { issuer } } = space;
    const { runId } = body;
    const inputIds = body.files.map(file => file.id);
    const db = this.storage.database;
    const args = [issuer, spaceId];
    const invalidated = new AbortController();
    const signal = AbortSignal.any([invalidated.signal, this.shutdown.signal, ...(turnSignal ? [turnSignal] : [])]);
    const isRunning = () => db.open && Boolean(db.prepare("select 1 from agent_space_runs where issuer=? and space_id=? and id=? and status='running'").get(...args, runId));
    const watch = setInterval(() => {
      if (signal.aborted) return;
      if (!isRunning()) invalidated.abort();
      else if (conversation?.organizationAuthorized && !conversation.organizationAuthorized()) {
        invalidated.abort(new AgentSpaceError(403, "SPACE_PERMISSION_DENIED", "组织会话授权已失效。"));
      }
    }, 250);
    try {
      const invoke = () => this.proxy.proxyJson({ method: "POST", pathname: "/agent-space/run", body, signal, timeoutMs: 100_000 });
      // 个人空间使用发布者模型。组织空间以真实发起人计入当前组织的模型额度。
      const executor = this.executionTenant(space);
      const result = await (executor ? runWithTenant(executor, invoke) : invoke());
      // 重启时由新进程收敛运行状态。旧实例取消代理并停止提交产物。
      if (!db.open || this.shutdown.signal.aborted) return;
      signal.throwIfAborted();
      if (!result.ok || result.status !== 200) {
        const code = (result.body as { error?: { code?: unknown } })?.error?.code;
        throw new AgentSpaceError(502, typeof code === "string" && /^(SPACE|MODEL|AGENT)_[A-Z_]+$/.test(code) ? code : "SPACE_RUN_FAILED", "Agent 执行失败。");
      }
      const output = (result.body as { data: AgentSpaceExecutionResult }).data;
      db.transaction(() => {
        if (!isRunning()) return;
        // 运行期间撤销成员资格、移除 Agent 或移入回收站时，丢弃待提交产物。
        if (conversation?.organizationAuthorized && !conversation.organizationAuthorized()) {
          throw new AgentSpaceError(403, "SPACE_PERMISSION_DENIED", "组织会话授权已失效。");
        }
        this.access.require(spaceId, "run", Boolean(space.organizationId));
        if (!db.prepare("select 1 from agent_space_agents where issuer=? and space_id=? and version_id=?").get(...args, versionId)) {
          throw new AgentSpaceError(409, "SPACE_AGENT_REMOVED", "运行期间 Agent 已从空间移除。");
        }
        inputIds.forEach(id => this.files.read(space, id));
        if ("deleteId" in output) {
          if (!inputIds.includes(output.deleteId)) throw new AgentSpaceError(400, "SPACE_DELETE_OUTSIDE_INPUTS", "仅能申请删除本次输入。");
          db.prepare("update agent_space_runs set status='waiting',delete_id=? where issuer=? and space_id=? and id=?")
            .run(output.deleteId, ...args, runId);
        } else {
          const file = this.files.add(space, "report-" + runId.slice(0, 8) + ".csv", spaceCsv(output.csv), runId);
          db.prepare("update agent_space_runs set status='succeeded',output_id=? where issuer=? and space_id=? and id=?")
            .run(file.id, ...args, runId);
        }
      }).immediate();
    } catch (error) {
      if (!db.open || this.shutdown.signal.aborted) return;
      const cause = invalidated.signal.reason instanceof AgentSpaceError ? invalidated.signal.reason : error;
      let code = cause instanceof AgentSpaceError ? cause.code : "SPACE_RUN_FAILED";
      if (turnSignal?.aborted) code = turnSignal.reason?.code === "WORKBENCH_INTERRUPTED" ? "SPACE_RUN_INTERRUPTED" : "SPACE_RUN_CANCELLED";
      db.prepare("update agent_space_runs set status='failed',error=? where issuer=? and space_id=? and id=? and status='running'")
        .run(code, ...args, runId);
    } finally { clearInterval(watch); }
  }

  decide(spaceId: string, runId: string, approved: unknown, organization = false) {
    const space = this.access.require(spaceId, "manage", organization);
    if (typeof approved !== "boolean") throw new AgentSpaceError(400, "SPACE_DECISION_INVALID", "请选择批准或拒绝。");
    const db = this.storage.database;
    const { issuer, subject } = space.actor;
    return db.transaction(() => {
      const run = this.get(issuer, spaceId, runId);
      if (run.status !== "waiting" || !run.deleteId) throw new AgentSpaceError(409, "SPACE_DECISION_CLOSED", "删除申请已经结束。");
      if (approved) {
        this.files.setTrashed(space, run.deleteId, true);
        invalidateUnauthorizedSpaceRuns(db, issuer, spaceId);
      }
      db.prepare("update agent_space_runs set status=?,error=? where issuer=? and space_id=? and id=?")
        .run(approved ? "succeeded" : "failed", approved ? null : "SPACE_DELETE_REJECTED", issuer, spaceId, runId);
      return this.visibleTo(this.get(issuer, spaceId, runId), subject);
    }).immediate();
  }

  private get(issuer: string, spaceId: string, runId: string): AgentSpaceRun {
    const row = this.storage.database.prepare("select " + runFields + " from agent_space_runs where issuer=? and space_id=? and id=?")
      .get(issuer, spaceId, runId) as RunRow | undefined;
    if (!row) throw new AgentSpaceError(404, "SPACE_RUN_NOT_FOUND", "运行记录不存在。");
    const { inputs, ...run } = row;
    return { ...run, inputIds: JSON.parse(inputs) };
  }
}
