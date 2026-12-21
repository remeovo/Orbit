import { execFile, execFileSync } from "node:child_process";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { runWithServiceTenant } from "@orbit/service-auth";
import { describe, expect, it, vi } from "vitest";
import { CsvSandbox } from "../../src/services/agent-space/csv-sandbox.js";
import { AgentSpaceExecutionService } from "../../src/services/agent-space/agent-space-execution.js";

const image = process.env.ORBIT_AGENT_SPACE_TEST_IMAGE_ID;
const runtime = process.env.ORBIT_AGENT_SPACE_OCI_RUNTIME ?? "runc";
const docker = promisify(execFile);
const label = (key: string) => "orbit.agent-space=" + createHash("sha256").update(key).digest("hex").slice(0, 32);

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
    expect(execFileSync("docker", ["ps", "-aq", "--filter", "label=" + label(root)], { encoding: "utf8" }).trim()).toBe("");
  }, 25_000);
});

it.skipIf(!image)("回收当前部署的残留容器，保留其他部署的容器", async () => {
  const root = randomUUID();
  const start = (key: string) => execFileSync("docker", ["run", "--detach", "--pull=never", "--runtime", runtime, "--network", "none",
    "--label", label(key), "--entrypoint", "sleep", image!, "60"], { encoding: "utf8", timeout: 8_000 }).trim();
  const own = start(root);
  let neighbor: string | undefined;
  try {
    neighbor = start(randomUUID());
    expect(await docker("docker", ["inspect", "--format", "{{.State.Running}}", own, neighbor])).toMatchObject({ stdout: "true\ntrue\n" });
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


it.skipIf(!image)("检查运行中的 OCI 限制，并在中止或异常退出后回收容器", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-csv-sandbox-probe-"));
  const tag = `orbit-agent-space-test:${randomUUID()}`;
  let sandbox: CsvSandbox | undefined;
  let built = false;
  const list = async () => (await docker("docker", ["ps", "-aq", "--filter", "label=" + label(root)], { timeout: 3_000 })).stdout.trim();
  try {
    // 沿用产品 Dockerfile，只替换入口脚本以检查实际容器并稳定保持运行。
    await copyFile(new URL("../../../../ops/agent-space/Dockerfile", import.meta.url), join(root, "Dockerfile"));
    await copyFile(new URL("../fixtures/csv-sandbox-probe.py", import.meta.url), join(root, "csv_report.py"));
    await docker("docker", ["build", "--tag", tag, root], { timeout: 60_000 });
    built = true;
    const probe = (await docker("docker", ["image", "inspect", "--format", "{{.Id}}", tag], { timeout: 5_000 })).stdout.trim();
    sandbox = new CsvSandbox(probe, runtime, root);
    await sandbox.recover();
    for (const method of ["abort", "kill"]) {
      const controller = new AbortController();
      const result = sandbox.run({}, controller.signal).catch((error: unknown) => error);
      try {
        const id = await vi.waitFor(async () => {
          const current = await list();
          expect(current).toMatch(/^[a-f0-9]{12}$/);
          await docker("docker", ["exec", current, "test", "-f", "/dev/shm/orbit-ready"], { timeout: 3_000 });
          return current;
        }, { timeout: 7_000, interval: 150 });
        const { stdout } = await docker("docker", ["inspect", id], { timeout: 3_000 });
        expect(JSON.parse(stdout)[0]).toMatchObject({
          Config: { User: "65534:65534" }, Mounts: [], State: { Running: true },
          HostConfig: {
            Runtime: runtime, NetworkMode: "none", ReadonlyRootfs: true, CapDrop: ["ALL"],
            SecurityOpt: ["no-new-privileges"], NanoCpus: 1_000_000_000, Memory: 134_217_728,
            MemorySwap: 134_217_728, PidsLimit: 16, ShmSize: 1_048_576,
          },
        });
        if (method === "abort") {
          controller.abort();
          expect(await result).toMatchObject({ name: "AbortError" });
        } else {
          await docker("docker", ["kill", id], { timeout: 5_000 });
          expect(await result).toMatchObject({ message: "SPACE_SANDBOX_FAILED" });
        }
        expect(await list()).toBe("");
      } finally {
        controller.abort();
        await result;
      }
    }
  } finally {
    try { await sandbox?.recover(); }
    finally {
      try { if (built) await docker("docker", ["image", "rm", tag], { timeout: 8_000 }); }
      finally { await rm(root, { recursive: true, force: true }); }
    }
  }
}, 100_000);
