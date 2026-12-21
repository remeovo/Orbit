import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { promisify } from "node:util";

const docker = promisify(execFile);

/** 将受限 CSV 操作交给一个全新、无网络及宿主挂载的容器。 */
export class CsvSandbox {
  private readonly deployment: string;

  constructor(private readonly image: string, private readonly runtime: string, runtimeRoot = process.cwd()) {
    if (!/^sha256:[a-f0-9]{64}$/.test(image) || !["runsc", "runc"].includes(runtime)
      || runtime === "runc" && process.env.NODE_ENV === "production") {
      throw new Error("Agent space requires a fixed image ID and an allowed OCI runtime");
    }
    this.deployment = createHash("sha256").update(runtimeRoot).digest("hex").slice(0, 32);
  }

  /** 单机 Agent 独占运行目录，启动时回收它中断后留下的容器。 */
  async recover() {
    const { stdout: runtimes } = await docker("docker", ["info", "--format", "{{json .Runtimes}}"], { timeout: 5_000 });
    if (!Object.hasOwn(JSON.parse(runtimes) as object, this.runtime)) throw new Error("Agent space OCI runtime is unavailable");
    await docker("docker", ["image", "inspect", this.image, "--format", "{{.Id}}"], { timeout: 5_000 });
    const { stdout } = await docker("docker", ["ps", "-aq", "--filter", "label=orbit.agent-space=" + this.deployment], { timeout: 5_000 });
    const ids = stdout.trim().split("\n").filter(id => /^[a-f0-9]{12,64}$/.test(id));
    if (ids.length) await docker("docker", ["rm", "-f", ...ids], { timeout: 10_000 });
  }

  async run(payload: unknown, signal: AbortSignal): Promise<unknown> {
    signal.throwIfAborted();
    const name = "orbit-space-csv-" + randomUUID();
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
    try {
      return await new Promise<unknown>((resolve, reject) => {
        const child = spawn("docker", ["run", "--rm", "-i", "--pull=never", "--name", name,
          "--label", "orbit.agent-space=" + this.deployment, "--runtime", this.runtime, "--network", "none", "--read-only",
          "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "65534:65534",
          "--cpus", "1", "--memory", "128m", "--memory-swap", "128m", "--pids-limit", "16",
          "--shm-size", "1m", "--log-driver", "none",
          "--entrypoint", "python", this.image, "-I", "/opt/orbit/csv_report.py"],
        { stdio: ["pipe", "pipe", "ignore"], signal: deadline });
        const output: Buffer[] = [];
        let bytes = 0;
        child.stdout.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 1_048_576) {
            child.kill("SIGKILL");
            return;
          }
          output.push(chunk);
        });
        child.on("error", reject);
        child.stdin.on("error", reject);
        child.on("close", code => {
          if (code !== 0 || deadline.aborted || bytes > 1_048_576) {
            reject(new Error(code === 2 ? "SPACE_CSV_INVALID" : "SPACE_SANDBOX_FAILED"));
            return;
          }
          try { resolve(JSON.parse(Buffer.concat(output).toString("utf8"))); }
          catch { reject(new Error("SPACE_SANDBOX_OUTPUT_INVALID")); }
        });
        child.stdin.end(JSON.stringify(payload));
      });
    } finally {
      await docker("docker", ["rm", "-f", name], { timeout: 5_000 }).catch(error => {
        if (!String(error.stderr ?? "").includes("No such container")) throw new Error("SPACE_SANDBOX_CLEANUP_FAILED");
      });
    }
  }
}
