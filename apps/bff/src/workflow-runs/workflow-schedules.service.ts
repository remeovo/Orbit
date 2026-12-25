import { createHash } from "node:crypto";
import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { parseWorkflowSchedule, type WorkflowSchedule, type WorkflowScheduleView } from "@orbit/runtime-contracts";
import { assertWorkflowJsonBudget, isTerminalWorkflowRunStatus, WorkflowResourceLimitError } from "@orbit/workflow-core";
import { AgentProxyService, getObject } from "../runtime-connection/agent-proxy.service.js";
import { WORKFLOWS_REPOSITORY, type WorkflowsRepository } from "../workflows/workflows.repository.js";
import { WorkflowRunControlError } from "./workflow-runs.errors.js";
import { WorkflowRunsService } from "./workflow-runs.service.js";
import { WorkflowScheduleDispatches } from "./workflow-schedule-dispatches.js";

const graceMs = 45_000;
const path = "/workflow-schedules";
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

function runId(scheduleId: string, claim: string) {
  const bytes = createHash("sha256").update(JSON.stringify([scheduleId, claim])).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 15) | 64;
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = bytes.toString("hex");
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

/** Reconciles native Mastra claims with the normal, version-pinned Orbit run path. */
@Injectable()
export class WorkflowSchedulesService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private sweep?: Promise<void>;
  private stopping = false;
  private readonly dispatching = new Map<string, Promise<void>>();
  private lastTrim = 0;
  private lastSweepError = "";

  constructor(
    @Inject(AgentProxyService) private readonly agent: AgentProxyService,
    @Inject(WORKFLOWS_REPOSITORY) private readonly workflows: Pick<WorkflowsRepository, "getVersion">,
    @Inject(WorkflowRunsService) private readonly runs: WorkflowRunsService,
    @Inject(WorkflowScheduleDispatches) private readonly receipts: WorkflowScheduleDispatches,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      if (this.sweep || this.stopping) return;
      this.sweep = this.reconcile().then(() => { this.lastSweepError = ""; }, error => {
        const message = String(error);
        if (!this.stopping && message !== this.lastSweepError) console.error("Workflow scheduler reconciliation failed", message);
        this.lastSweepError = message;
      }).finally(() => { this.sweep = undefined; });
    }, 3_000);
    this.timer.unref();
  }

  async onModuleDestroy() {
    this.stopping = true;
    clearInterval(this.timer);
    await this.sweep;
    await Promise.allSettled([...this.dispatching.values()]);
  }

  async list(workflowId: unknown) {
    if (typeof workflowId !== "string" || !workflowId.trim()) throw new WorkflowRunControlError(400, "WORKFLOW_SCHEDULE_INVALID", "请选择 Workflow。");
    return (await this.plans()).filter(plan => plan.workflowId === workflowId).map(plan => this.view(plan));
  }

  async create(body: unknown) {
    let input;
    try { input = parseWorkflowSchedule(body); }
    catch (error) { throw new WorkflowRunControlError(400, "WORKFLOW_SCHEDULE_INVALID", (error as Error).message); }
    assertWorkflowJsonBudget(input.inputs, 16_384);
    if (!this.workflows.getVersion(input.workflowId, input.versionId)) {
      throw new WorkflowRunControlError(404, "WORKFLOW_VERSION_NOT_FOUND", "该 Workflow 发布版本不存在。");
    }
    return this.view(await this.request<WorkflowSchedule>("POST", path, input));
  }

  async update(id: string, status: unknown) {
    if (status !== "active" && status !== "paused") throw new WorkflowRunControlError(400, "WORKFLOW_SCHEDULE_INVALID", "计划状态无效。");
    return this.view(await this.request<WorkflowSchedule>("PATCH", `${path}/${encodeURIComponent(id)}`, { status }));
  }

  async remove(id: string) {
    await this.request("DELETE", `${path}/${encodeURIComponent(id)}`);
    return { id };
  }

  async runNow(id: string, requestId: unknown) {
    if (typeof requestId !== "string" || !uuid.test(requestId)) throw new WorkflowRunControlError(400, "WORKFLOW_SCHEDULE_INVALID", "试跑请求 ID 无效。");
    const plan = (await this.plans()).find(item => item.id === id);
    if (!plan) throw new WorkflowRunControlError(404, "WORKFLOW_SCHEDULE_NOT_FOUND", "定时计划不存在。");
    const current = this.dispatching.get(id);
    if (current) await current;
    await this.dispatch(plan, runId(id, requestId), Date.now());
    return this.view(plan);
  }

  private async reconcile() {
    const plans = await this.plans();
    if (this.stopping) return;
    const now = Date.now();
    if (now - this.lastTrim >= 86_400_000) { this.receipts.trim(now); this.lastTrim = now; }
    const results = await Promise.allSettled(plans.map(async plan => {
      if (this.stopping || this.dispatching.has(plan.id)) return;
      const pending = this.receipts.pending(plan.id);
      if (pending) await this.dispatch(plan, pending.runId, pending.scheduledAt);
      if (plan.status === "active" && plan.claim && !this.stopping) {
        await this.dispatch(plan, runId(plan.id, plan.claim.id), plan.claim.scheduledAt);
      }
    }));
    const failure = results.find(result => result.status === "rejected");
    if (failure) throw failure.reason;
  }

  private async dispatch(plan: WorkflowSchedule, id: string, scheduledAt: number) {
    if (this.stopping) return;
    if (this.dispatching.has(plan.id)) throw new WorkflowRunControlError(409, "WORKFLOW_SCHEDULE_BUSY", "此计划正在提交运行，请稍后重试。");
    const pending = this.launch(plan, id, scheduledAt);
    this.dispatching.set(plan.id, pending);
    try { await pending; }
    finally { this.dispatching.delete(plan.id); }
  }

  private async launch(plan: WorkflowSchedule, id: string, scheduledAt: number) {
    const existing = this.receipts.get(id);
    if (existing && existing.status !== "pending") return;
    this.receipts.claim(id, plan.id, scheduledAt);
    if (existing && await this.lookup(id)) { this.receipts.finish(id, "started"); return; }
    if (Date.now() - (existing?.scheduledAt ?? scheduledAt) > graceMs) { this.receipts.finish(id, "missed"); return; }
    const previous = this.receipts.previous(plan.id, id);
    if (previous) {
      const run = await this.lookup(previous.runId);
      if ((run && !isTerminalWorkflowRunStatus(run.status)) || (!run && previous.status === "pending")) {
        this.receipts.finish(id, "overlap");
        return;
      }
    }
    if (this.stopping) return;
    try {
      await this.runs.start({ workflowId: plan.workflowId, versionId: plan.versionId, mode: "production", inputs: plan.inputs }, id);
      this.receipts.finish(id, "started");
    } catch (error) {
      if (!(error instanceof WorkflowRunControlError || error instanceof WorkflowResourceLimitError)) throw error;
      if (error.statusCode >= 500 && error.code === "WORKFLOW_START_UNCONFIRMED") return;
      if (await this.lookup(id)) { this.receipts.finish(id, "started"); return; }
      this.receipts.finish(id, "failed", error.message);
    }
  }

  private async lookup(id: string) {
    try { return await this.runs.get(id, AbortSignal.timeout(1_000)); }
    catch (error) {
      if (error instanceof WorkflowRunControlError && error.code === "WORKFLOW_RUN_NOT_FOUND") return undefined;
      throw error;
    }
  }

  private view({ claim: _, ...plan }: WorkflowSchedule): WorkflowScheduleView {
    return { ...plan, history: this.receipts.history(plan.id) };
  }

  private plans() { return this.request<WorkflowSchedule[]>("GET", path); }

  private async request<T>(method: "GET" | "POST" | "PATCH" | "DELETE", pathname: string, body?: unknown): Promise<T> {
    const response = await this.agent.proxyJson({ method, pathname, body, timeoutMs: 4_000 });
    const payload = getObject(response.body);
    if (!response.ok || response.status >= 400) {
      const error = getObject(payload.error);
      throw new WorkflowRunControlError(response.status, String(error.code ?? "WORKFLOW_SCHEDULE_UNAVAILABLE"),
        response.status === 404 && method === "GET" ? "当前 Runtime 未启用定时运行。" : String(error.message ?? "暂时无法连接定时服务。"));
    }
    return payload.data as T;
  }
}
