import { Inject, Injectable } from "@nestjs/common";
import type { WorkflowScheduleDispatch } from "@orbit/runtime-contracts";
import { WorkflowDatabase } from "../storage/workflow-database.js";

type DispatchRow = Omit<WorkflowScheduleDispatch, "runId" | "message"> & { runId: string; message: string | null };
const fields = "run_id as runId, scheduled_at as scheduledAt, status, message";

/** Product receipts provide idempotency and link a native schedule claim to its Orbit run. */
@Injectable()
export class WorkflowScheduleDispatches {
  constructor(@Inject(WorkflowDatabase) private readonly storage: WorkflowDatabase) {}

  get(id: string) {
    return this.storage.database.prepare(`select ${fields} from workflow_schedule_dispatches where run_id=?`).get(id) as DispatchRow | undefined;
  }

  pending(id: string) {
    return this.storage.database.prepare(`select ${fields} from workflow_schedule_dispatches
      where schedule_id=? and status='pending' order by scheduled_at limit 1`).get(id) as DispatchRow | undefined;
  }

  previous(scheduleId: string, id: string) {
    return this.storage.database.prepare(`select ${fields} from workflow_schedule_dispatches
      where schedule_id=? and run_id<>? and status in ('pending','started') order by scheduled_at desc limit 1`)
      .get(scheduleId, id) as DispatchRow | undefined;
  }

  history(scheduleId: string): WorkflowScheduleDispatch[] {
    return (this.storage.database.prepare(`select d.run_id as runId, d.scheduled_at as scheduledAt, d.status, d.message, r.id as currentRun
      from workflow_schedule_dispatches d
      left join workflow_runs r on r.issuer='' and r.tenant_id='' and r.id=d.run_id
      where schedule_id=? order by scheduled_at desc limit 8`).all(scheduleId) as (DispatchRow & { currentRun: string | null })[])
      .map(({ runId, currentRun, message, status, scheduledAt }) => ({ status, scheduledAt,
        ...(currentRun && status === "started" ? { runId } : {}), ...(message ? { message } : {}) }));
  }

  claim(id: string, scheduleId: string, at: number) {
    this.storage.database.prepare(`insert or ignore into workflow_schedule_dispatches values (?,?,?,'pending',null)`).run(id, scheduleId, at);
  }

  finish(id: string, status: Exclude<WorkflowScheduleDispatch["status"], "pending">, message?: string) {
    this.storage.database.prepare("update workflow_schedule_dispatches set status=?, message=? where run_id=? and status='pending'")
      .run(status, message?.slice(0, 400) ?? null, id);
  }

  trim(now: number) {
    this.storage.database.prepare("delete from workflow_schedule_dispatches where scheduled_at < ?").run(now - 90 * 24 * 60 * 60 * 1000);
  }
}
