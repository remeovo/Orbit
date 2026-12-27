import { execFile, spawn } from "node:child_process";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

/** 用隔离目录启动真实 Worker。传入测试镜像时，由 Docker Desktop Linux VM 执行。 */
export async function startWorkflowWorkerProcess(options: {
  name: string;
  root: string;
  url: string;
  models: string;
  certificate?: string;
  linuxImage?: string;
  prepare?: (cwd: string) => Promise<void>;
}) {
  const { name, root, url, models, certificate, linuxImage } = options;
  const cwd = join(root, name);
  await mkdir(cwd);
  await options.prepare?.(cwd);
  const env = { NODE_ENV: "test", AGENT_MODE: "local", AGENT_PRIVACY_PERSISTENCE_MODE: "default", MODEL_CODING: "",
    MODEL_CONFIG_FILE: models, MODEL_ID: "driver", ORBIT_WORKFLOW_WORKER_URL: url, ORBIT_WORKFLOW_WORKER_TOKEN: process.env.ORBIT_WORKFLOW_WORKER_TOKEN!,
    LANGFUSE_BASE_URL: "", LANGFUSE_PUBLIC_KEY: "", LANGFUSE_SECRET_KEY: "",
    ...(certificate ? { NODE_EXTRA_CA_CERTS: certificate, NODE_TLS_REJECT_UNAUTHORIZED: "1" } : {}),
  };
  const container = linuxImage ? `orbit-worker-test-${crypto.randomUUID()}` : undefined;
  const entry = fileURLToPath(new URL("../../dist/entrypoints/workflow-worker.js", import.meta.url));
  let executable = process.execPath;
  let args = [entry];
  if (container && linuxImage) {
    if (process.platform !== "darwin" || !certificate) throw new Error("Worker VM smoke requires macOS Docker Desktop and HTTPS");
    const gateway = "host.docker.internal";
    const config = JSON.parse(await readFile(models, "utf8"));
    const modelUrl = new URL(config.providers.fixture.baseUrl);
    modelUrl.hostname = gateway;
    config.providers.fixture.baseUrl = modelUrl.href;
    const vmModels = join(cwd, "vm-models.json");
    await writeFile(vmModels, JSON.stringify(config));
    executable = "docker";
    args = ["run", "--rm", "--pull=never", "--name", container,
      "--tmpfs", "/worker:uid=1000,gid=1000,mode=0700",
      "--mount", `type=bind,src=${await realpath(vmModels)},dst=/tmp/orbit-models.json,readonly`,
      "--mount", `type=bind,src=${await realpath(certificate)},dst=/tmp/orbit-worker-ca.crt,readonly`,
      ...Object.keys(env).map(key => `--env=${key}`), linuxImage];
    const workerUrl = new URL(url);
    workerUrl.hostname = gateway;
    Object.assign(env, { MODEL_CONFIG_FILE: "/tmp/orbit-models.json", NODE_EXTRA_CA_CERTS: "/tmp/orbit-worker-ca.crt", ORBIT_WORKFLOW_WORKER_URL: workerUrl.href });
  }
  const child = spawn(executable, args, { cwd, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, ...env } });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-8_000); });
  child.on("error", error => console.error(`${name} failed to start`, error));
  const exited = new Promise<void>(resolve => {
    child.once("error", () => resolve());
    child.once("exit", code => {
      if (code && code !== 137) console.error(`${name} exited with code ${code}`, stderr);
      resolve();
    });
  });
  return {
    child,
    async close() {
      try {
        if (container) {
          await promisify(execFile)("docker", ["rm", "--force", container], { timeout: 10_000 }).catch(error => {
            if (!String(error.stderr).includes("No such container")) throw error;
          });
        }
      } finally {
        child.kill("SIGKILL");
        await exited;
        child.stderr.destroy();
      }
    },
  };
}
