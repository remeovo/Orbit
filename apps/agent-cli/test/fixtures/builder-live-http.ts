import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { createBffHttpServer } from "../../../bff/dist/server.js";
import { readAgentBuilderEvents, type AgentBuilderSession } from "@orbit/runtime-contracts";

/** 启动隔离的生产 Agent HTTP 进程与真实 BFF；只读挂载已有模型连接，其余数据独立。 */
export async function createBuilderLiveHttp(connectionRoot: string, port = 0, agentEnvironment: NodeJS.ProcessEnv = {}, prepareAgent?: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "orbit-builder-live-http-"));
  const agentRoot = join(root, "agent"), bffRoot = join(root, "bff");
  await mkdir(join(agentRoot, ".runtime"), { recursive: true }); await mkdir(bffRoot);
  await symlink(connectionRoot, join(agentRoot, ".runtime", "model-connections"), "dir");
  const token = "builder-live-isolated-service-token-0123456789";
  const entry = new URL("../../dist/entrypoints/server.js", import.meta.url).href;
  let child: ChildProcess | undefined;
  const supervised = agentEnvironment.ORBIT_RUNTIME_FAILOVER === "1";
  const workerEvents: Array<{ event: string; pid: number; signal?: NodeJS.Signals; replacement?: boolean }> = [];
  async function startAgent(port: number) {
    if (supervised && !port) {
      const probe = createServer();
      await new Promise<void>(resolve => probe.listen(0, "127.0.0.1", resolve));
      const address = probe.address();
      if (!address || typeof address === "string") throw new Error("隔离 Agent 未分配端口。");
      port = address.port;
      await new Promise<void>(resolve => probe.close(() => resolve()));
    }
    const program = `import { runServer } from ${JSON.stringify(entry)}; const server = await runServer({ port: ${port}, mode: "local", bindAddress: "127.0.0.1" }); console.log("QA_READY:"+server.address().port);`;
    const args = supervised ? [fileURLToPath(entry)] : ["--input-type=module", "--eval", program];
    const processHandle = spawn(process.execPath, args, { cwd: agentRoot, env: { ...process.env, NODE_ENV: "test", AGENT_MODE: "local", AGENT_SERVICE_TOKEN: token, AGENT_SKILLHUB_ROOTS: join(bffRoot, "skills"), ...agentEnvironment,
      ...(supervised ? { AGENT_HTTP_HOST: "127.0.0.1", AGENT_HTTP_PORT: String(port) } : {}),
    }, stdio: ["ignore", "pipe", "pipe"] });
    child = processHandle;
    processHandle.stderr.resume();
    return new Promise<number>((resolve, reject) => {
      let pending = ""; const timer = setTimeout(() => reject(new Error("隔离 Agent 启动超时。")), 30000);
      processHandle.once("error", () => { clearTimeout(timer); reject(new Error("隔离 Agent 无法启动。")); });
      processHandle.once("exit", () => { clearTimeout(timer); reject(new Error("隔离 Agent 提前退出。")); });
      const readLines = (chunk: Buffer) => {
        const lines = (pending + chunk.toString()).split("\n");
        pending = (lines.pop() ?? "").slice(-8000);
        for (const line of lines) {
          const ready = /^QA_READY:(\d+)$/.exec(line);
          if (ready) { clearTimeout(timer); resolve(Number(ready[1])); }
          if (!line.startsWith('{"event":"runtime.worker.')) continue;
          const event = JSON.parse(line);
          workerEvents.push(event);
          if (event.event === "runtime.worker.ready") { clearTimeout(timer); resolve(event.port); }
        }
      };
      processHandle.stdout.on("data", readLines);
    });
  }
  const stopAgent = async (signal: NodeJS.Signals = "SIGTERM") => {
    const current = child;
    if (!current?.pid || current.exitCode !== null || current.signalCode !== null) return;
    const done = new Promise<void>(resolve => current.once("exit", () => resolve()));
    current.kill(signal);
    const timer = setTimeout(() => current.kill("SIGKILL"), supervised ? 10_000 : 4_000);
    try { await done; } finally { clearTimeout(timer); }
  };
  let bff: { server: Awaited<ReturnType<typeof createBffHttpServer>>; shutdown: Promise<unknown> } | undefined;
  async function startBff(agentUrl: string, port: number) {
    const shutdown = Promise.withResolvers<unknown>();
    const server = await createBffHttpServer({ agentBaseUrl: agentUrl, agentServiceToken: token, filePath: join(bffRoot, "state.json"),
      workflowDataRoot: join(bffRoot, "workflows"), skillDataRoot: join(bffRoot, "skills"), skillsRoot: join(bffRoot, "builtin"),
      registryServiceUrl: "", remoteRegistryUrl: join(bffRoot, "registry.json"), onShutdown: shutdown.resolve });
    bff = { server, shutdown: shutdown.promise };
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => { server.off("error", reject); resolve(); });
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("隔离 BFF 无有效端口。");
    return address.port;
  }
  async function stopBff() {
    if (!bff) return;
    const { server, shutdown } = bff;
    bff = undefined;
    server.close();
    server.closeAllConnections();
    const error = await shutdown;
    if (error !== undefined) throw error;
  }
  async function close() {
    try { await stopBff(); }
    finally {
      try { await stopAgent(); }
      finally { await rm(root, { recursive: true, force: true }); }
    }
  }
  try {
    await prepareAgent?.(agentRoot);
    const agentPort = await startAgent(0);
    const agentUrl = `http://127.0.0.1:${agentPort}`;
    const bffPort = await startBff(agentUrl, port);
    const baseUrl = `http://127.0.0.1:${bffPort}`;
    return { root, baseUrl, agentUrl, workerEvents,
      /** 完整关闭旧 BFF，再以同一端口和数据库重建 HTTP 服务。 */
      async restartBff() {
        await stopBff();
        await startBff(agentUrl, bffPort);
      },
      /** 模拟崩溃后在同一数据目录和端口启动，BFF 继续代理原运行。 */
      async restartAgent() {
        await stopAgent("SIGKILL");
        await startAgent(agentPort);
      },
      async api<T>(path: string, body?: unknown, method = "POST"): Promise<T> {
        const response = await fetch(baseUrl + path, { method: body === undefined ? "GET" : method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        const result = await response.json();
        if (!response.ok) throw new Error(`HTTP ${response.status} ${result.error?.code ?? ""}: ${result.error?.message ?? "请求失败"}`);
        return (result.data ?? result) as T;
      },
      async turn(session: AgentBuilderSession, message: string) {
        const response = await fetch(`${baseUrl}/api/agent-builder/sessions/${session.id}/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision: session.revision, modelId: session.modelId, message, turnId: crypto.randomUUID() }) });
        if (!response.body) throw new Error("缺少搭建响应。");
        let saved: AgentBuilderSession | undefined;
        for await (const event of readAgentBuilderEvents(response.body)) {
          if (event.type === "error") throw new Error(`${event.code}: ${event.message}`);
          if (event.type === "session") saved = event.session;
        }
        if (!saved) throw new Error("搭建没有完整保存。"); return saved;
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
