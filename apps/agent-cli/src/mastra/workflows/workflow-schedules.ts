import { EventEmitterPubSub } from "@mastra/core/events";
import type { Mastra } from "@mastra/core/mastra";
import { createEventedWorkflow, createStep } from "@mastra/core/workflows";
import type { AnySchedule } from "@mastra/core/schedules";
import { parseWorkflowSchedule, type WorkflowSchedule, type WorkflowScheduleInput } from "@orbit/runtime-contracts";
import { assertWorkflowJsonBudget } from "@orbit/workflow-core";
import { z } from "zod";

const target = "orbit-published-workflow-schedule";
const empty = z.object({});
const marker = createStep({ id: "record-trigger", inputSchema: empty, outputSchema: empty, execute: async () => ({}) });

/** The durable claim is the delivery for Orbit. Avoid an additional engine run for the internal target. */
export class WorkflowScheduleEvents extends EventEmitterPubSub {
  override async publish(...args: Parameters<EventEmitterPubSub["publish"]>) {
    const [, event] = args;
    if (event.type === "workflow.start" && event.data?.workflowId === target) return;
    await super.publish(...args);
  }
}

/** Register the stable target required by the native scheduler's readiness guard. */
export function registerWorkflowScheduleTarget(mastra: Mastra) {
  mastra.addWorkflow(createEventedWorkflow({ id: target, inputSchema: empty, outputSchema: empty }).then(marker).commit());
}

function project(schedule: AnySchedule): WorkflowSchedule {
  const input = parseWorkflowSchedule(schedule.metadata);
  const id = schedule.lastRunId;
  const prefix = `sched_${schedule.id}_`;
  const scheduledAt = id?.startsWith(prefix) ? Number(id.slice(prefix.length)) : NaN;
  return { ...input, id: schedule.id, status: schedule.status, nextFireAt: schedule.nextFireAt,
    ...(id && Number.isSafeInteger(scheduledAt) && scheduledAt > 0 ? { claim: { id, scheduledAt } } : {}) };
}

/** Manage Orbit plans using the native Mastra schedule store and Croner. */
export class WorkflowSchedulesRuntime {
  private creating = false;

  constructor(private readonly mastra: Mastra) {}

  async list() { return (await this.mastra.schedules.list({ workflowId: target })).map(project); }

  async create(input: WorkflowScheduleInput) {
    assertWorkflowJsonBudget(input.inputs, 16_384);
    if (this.creating) throw new Error("正在创建另一条计划，请稍后重试。");
    this.creating = true;
    try {
      if ((await this.list()).length >= 32) throw new Error("本机最多可保存 32 条定时计划。");
      const [hour, minute] = input.time.split(":").map(Number);
      return project(await this.mastra.schedules.create({ workflowId: target, cron: `${minute} ${hour} * * ${input.weekday ?? "*"}`,
        timezone: input.timezone, metadata: input, inputData: {} }));
    } finally { this.creating = false; }
  }

  async require(id: string) {
    const schedule = await this.mastra.schedules.get(id);
    return schedule?.workflowId === target ? project(schedule) : undefined;
  }

  async setStatus(id: string, status: "paused" | "active") {
    return project(await (status === "paused" ? this.mastra.schedules.pause(id) : this.mastra.schedules.resume(id)));
  }

  async remove(id: string) { await this.mastra.schedules.delete(id); }
}
