import type { OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import type { SpaceWorkflowData } from "../agent-spaces/space-workflow-data.js";
import { runWithTenant } from "../identity/tenant-context.js";
import type { WorkflowRunsService } from "./workflow-runs.service.js";

/** 无浏览器订阅时补收文件运行终态，重启后从数据库继续。 */
export class SpaceWorkflowReconciliation implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private pending?: Promise<void>;
  private readonly shutdown = new AbortController();

  constructor(private readonly data: SpaceWorkflowData, private readonly runs: WorkflowRunsService) {}

  onModuleInit() {
    this.timer = setInterval(() => this.tick(), 2_500);
    this.timer.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    this.shutdown.abort();
    await this.pending;
  }

  private tick() {
    if (this.pending || this.shutdown.signal.aborted) return;
    this.pending = this.sweep().catch(() => console.error("Space Workflow reconciliation could not claim work"))
      .finally(() => { this.pending = undefined; });
  }

  private async sweep() {
    const results = await Promise.allSettled(this.data.claimPending().map(({ id, workflowId, ...tenant }) =>
      runWithTenant(tenant, () => this.runs.reconcileSpaceRun(id, workflowId,
        AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(4_000)])))));
    if (!this.shutdown.signal.aborted && results.some(result => result.status === "rejected")) {
      console.error("Space Workflow reconciliation will retry an unconfirmed outcome");
    }
  }
}
