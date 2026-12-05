import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { runWithServiceTenant } from "@orbit/service-auth";
import { describe, expect, it, vi } from "vitest";
import { CsvSandbox } from "../../src/services/agent-space/csv-sandbox.js";
import { AgentSpaceExecutionService } from "../../src/services/agent-space/agent-space-execution.js";

const image = process.env.ORBIT_AGENT_SPACE_TEST_IMAGE_ID;
const runtime = process.env.ORBIT_AGENT_SPACE_OCI_RUNTIME ?? "runc";

describe.skipIf(!image)("Agent 空间 CSV 容器", () => {
  it("以真实 Python 沙箱汇总和环比，模型只收到列名", async () => {
    const root = randomUUID();
    const sandbox = new CsvSandbox(image!, runtime, root);
    await sandbox.recover();
    const generateText = vi.fn()
      .mockResolvedValueOnce({ text: '{"operation":"sum","group":"region","measure":"sales"}' })
      .mockResolvedValueOnce({ text: '{"operation":"compare","group":"region","measure":"sales","previousGroup":"group","previousMeasure":"total"}' });
    const execution = new AgentSpaceExecutionService({ generateText }, sandbox);
    const owner = { issuer: "https://id.example", tenantId: "personal:test", subject: "user" };
    const common = { runId: randomUUID(), reference: "org-connection:" + randomUUID(), instructions: ["销售报表"], task: "汇总数据" };
    const run = (files: { id: string; csv: string }[]) =>
      runWithServiceTenant(owner, () => execution.run({ ...common, files }, AbortSignal.timeout(15_000)));
    const report = await run([{ id: randomUUID(), csv: "region,sales\nEast,10\n" }]);
    expect(report).toEqual({ csv: "group,total\r\nEast,10\r\n" });
    if (!("csv" in report)) throw new Error("Expected report");
    await expect(run([{ id: randomUUID(), csv: "region,sales\nEast,20\n" }, { id: randomUUID(), csv: report.csv }]))
      .resolves.toEqual({ csv: "group,current,previous,change_pct\r\nEast,20,10,100.00\r\n" });
    expect(JSON.stringify(generateText.mock.calls)).not.toContain("East");
    await expect(run([{ id: randomUUID(), csv: "region,sales\nEast\n" }])).rejects.toThrow("SPACE_CSV_INVALID");
    const sumPlan = { operation: "sum", group: "region", measure: "sales" };
    const large = await sandbox.run({ mode: "report", plan: sumPlan, files: [
      { csv: "region,sales\n-East,99999999999999\n-East,1\n'West,10\n" },
    ] }, AbortSignal.timeout(8_000));
    expect(large).toBe("group,total\r\n''West,10\r\n'-East,100000000000000\r\n");
    await expect(sandbox.run({ mode: "report", plan: { ...sumPlan, operation: "compare", previousGroup: "group", previousMeasure: "total" }, files: [
      { csv: "region,sales\n-East,99999999999999\n-East,10000000000001\n'West,20\n" },
      { csv: large, generated: true },
    ] }, AbortSignal.timeout(8_000))).resolves.toBe(
      "group,current,previous,change_pct\r\n''West,20,10,100.00\r\n'-East,110000000000000,100000000000000,10.00\r\n",
    );
    expect(execFileSync("docker", ["ps", "-aq", "--filter", "label=orbit.agent-space=" + createHash("sha256").update(root).digest("hex").slice(0, 32)], { encoding: "utf8" }).trim()).toBe("");
  }, 25_000);
});

it.skipIf(!image)("回收当前部署的残留容器，保留其他部署的容器", async () => {
  const root = randomUUID();
  const label = (key: string) => "orbit.agent-space=" + createHash("sha256").update(key).digest("hex").slice(0, 32);
  const create = (key: string) => execFileSync("docker", ["create", "--label", label(key), image!], { encoding: "utf8" }).trim();
  const own = create(root);
  let neighbor: string | undefined;
  try {
    neighbor = create(randomUUID());
    const sandbox = new CsvSandbox(image!, runtime, root);
    await sandbox.recover();
    const exists = (id: string) => execFileSync("docker", ["ps", "-aq", "--filter", "id=" + id], { encoding: "utf8" }).trim();
    expect(exists(own)).toBe("");
    expect(exists(neighbor)).toBe(neighbor.slice(0, 12));
  } finally {
    for (const id of [own, neighbor]) {
      if (!id) continue;
      const present = execFileSync("docker", ["ps", "-aq", "--filter", "id=" + id], { encoding: "utf8" }).trim();
      if (present) execFileSync("docker", ["rm", "-f", id]);
    }
  }
}, 20_000);
