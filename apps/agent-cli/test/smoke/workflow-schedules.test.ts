import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { getOrCreateMastraRuntime, shutdownMastraRuntime } from "../../src/mastra/instance/factory.js";
import { WorkflowSchedulesRuntime } from "../../src/mastra/workflows/workflow-schedules.js";

it("persists the native Mastra claim, pause and version binding across a local restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-schedule-runtime-"));
  const options = { root, persistenceEnabled: true, localWorkflowSchedules: true };
  let clock: ReturnType<typeof vi.spyOn> | undefined;
  try {
    const { mastra } = await getOrCreateMastraRuntime(options);
    await mastra.startWorkers();
    const runtime = new WorkflowSchedulesRuntime(mastra);
    const binding = { workflowId: "report", versionId: "release-v3", time: "09:00", timezone: "Asia/Shanghai", weekday: 1, inputs: { month: "December" } };
    const plan = await runtime.create(binding);
    expect(new Date(plan.nextFireAt).toISOString()).toMatch(/T01:00:00\.000Z$/);
    clock = vi.spyOn(Date, "now").mockReturnValue(plan.nextFireAt);
    await mastra.scheduler!.tick();
    await mastra.scheduler!.tick();
    const fired = await runtime.require(plan.id);
    expect(fired?.claim).toMatchObject({ scheduledAt: plan.nextFireAt });
    const triggers = await (await mastra.getStorage()!.getStore("schedules"))!.listTriggers(plan.id);
    expect(triggers.map(item => item.runId)).toEqual([fired?.claim?.id]);
    await runtime.setStatus(plan.id, "paused");
    clock.mockRestore();
    clock = undefined;
    await shutdownMastraRuntime(options);
    const restarted = await getOrCreateMastraRuntime(options);
    await restarted.mastra.startWorkers();
    const recovered = new WorkflowSchedulesRuntime(restarted.mastra);
    expect(await recovered.require(plan.id)).toMatchObject({ ...binding, status: "paused", claim: fired?.claim });
    expect((await recovered.setStatus(plan.id, "active")).status).toBe("active");
    await recovered.remove(plan.id);
    expect(await recovered.require(plan.id)).toBeUndefined();
  } finally {
    clock?.mockRestore();
    await shutdownMastraRuntime(options);
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);
