import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { desktopAuthorization, desktopHost } from "./endpoint.mjs";
import { configureLocalHttp } from "./local-http.mjs";

const dataRoot = process.cwd();
const portFile = join(dataRoot, "desktop-port.txt");
const resources = new URL("../../", import.meta.url);
const windowToken = process.env.ORBIT_DESKTOP_WINDOW_TOKEN;
const serviceToken = randomBytes(32).toString("hex");
const registryToken = randomBytes(32).toString("hex");
const servers = [];
const startup = new AbortController();
let closing = false;
let bffShutdown;

async function stop() {
  if (closing) return;
  closing = true;
  startup.abort();
  const deadline = setTimeout(() => process.exit(1), 8_000).unref();
  await booted;
  try {
    // BFF 先停止接入并收敛产品写入，此时 Runtime 和 Registry 仍可用。
    for (const server of servers.reverse()) {
      const closed = new Promise((resolve, reject) => server.close(error => {
        if (error && error.code !== "ERR_SERVER_NOT_RUNNING") reject(error);
        else resolve();
      }));
      server.closeAllConnections();
      await closed;
      if (bffShutdown?.server === server) {
        const error = await bffShutdown.completed;
        if (error) throw error;
      }
    }
    clearTimeout(deadline);
  } catch (error) {
    console.error("Orbit desktop shutdown failed", error);
    process.exitCode = 1;
  } finally {
    if (process.connected) process.disconnect();
  }
}

process.once("disconnect", () => void stop());
process.once("SIGTERM", () => void stop());
process.once("SIGINT", () => void stop());

async function listen(server, port = 0) {
  if (!servers.includes(server)) servers.push(server);
  startup.signal.throwIfAborted();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, desktopHost, resolve);
  });
  return `http://${desktopHost}:${server.address().port}`;
}

async function start() {
  if (!process.connected || !/^[a-f0-9]{64}$/.test(windowToken ?? "")) throw new Error("Orbit desktop host is required");
  delete process.env.ORBIT_DESKTOP_WINDOW_TOKEN;
  const builtin = fileURLToPath(new URL("skills/", resources));
  const seed = fileURLToPath(new URL("registries/default-skill-registry.json", resources));
  const webRoot = fileURLToPath(new URL("web/", resources));
  const skillDataRoot = join(dataRoot, ".data", "skills");
  const managed = {
    AGENT_SERVICE_TOKEN: serviceToken,
    AGENT_SKILL_ROOTS: builtin,
    AGENT_SKILLHUB_ROOTS: skillDataRoot,
    ORBIT_BUILTIN_SKILLS_ROOT: builtin,
    NODE_ENV: "development",
  };
  Object.assign(process.env, managed);
  const [{ runServer }, { createBffHttpServer }, { createSkillRegistryHttpServer }] = await Promise.all([
    import("agent-runtime/server"), import("agent-bff/server"), import("skill-registry/server"),
  ]);
  // Runtime 可以从工作目录读取 .env，宿主管理的服务地址和凭据由应用重新固定。
  Object.assign(process.env, managed);
  const registryRoot = join(dataRoot, ".data", "registry");
  await mkdir(registryRoot, { recursive: true, mode: 0o700 });
  const registryUrl = await listen(createSkillRegistryHttpServer({
    dbPath: join(registryRoot, "registry.sqlite"), packageRoot: join(registryRoot, "packages"),
    seedRegistryUrl: seed, adminToken: registryToken, loopbackServiceOnly: true,
  }));
  const runtime = await runServer({ mode: "local", port: 0, bindAddress: desktopHost, agentServiceToken: serviceToken, enableShutdownHooks: false });
  servers.push(runtime);
  startup.signal.throwIfAborted();
  const bffClosed = Promise.withResolvers();
  const bff = await createBffHttpServer({
    identity: { mode: "local" }, agentServiceToken: serviceToken, agentBaseUrl: `http://${desktopHost}:${runtime.address().port}`,
    skillsRoot: builtin, skillDataRoot, registryServiceUrl: registryUrl, registryAdminToken: registryToken, registryRequireAuth: true,
    workflowDataRoot: join(dataRoot, ".data", "workflows"), filePath: join(dataRoot, ".data", "store.json"),
    configureLocalHttp: http => configureLocalHttp(http, { webRoot, windowToken, serviceToken }), onShutdown: bffClosed.resolve,
  });
  servers.push(bff);
  bffShutdown = { server: bff, completed: bffClosed.promise };
  const savedPort = await readFile(portFile, "utf8").catch(error => {
    if (error.code === "ENOENT") return "0";
    throw error;
  });
  const port = Number(savedPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Orbit 桌面工作台的本机端口配置无效。");
  // 保留同一页面来源，让 Chromium 的工作台偏好可以跨应用重启读取。
  const origin = await listen(bff, port);
  process.env.ORBIT_WORKBENCH_BFF_URL = origin;
  const response = await fetch(`${origin}/api/readyz`, {
    headers: { [desktopAuthorization]: `Bearer ${windowToken}` }, signal: AbortSignal.any([startup.signal, AbortSignal.timeout(5_000)]),
  });
  if (!response.ok || !(await response.json()).ok) throw new Error("Orbit 工作台未能连接本机 Runtime。");
  if (process.argv.includes("--verify-restored-workspace")) {
    // 健康接口只统计行数。恢复时读取目录，检查结构和元数据是否兼容。
    const registry = await fetch(`${registryUrl}/skills`, {
      headers: { Authorization: `Bearer ${registryToken}` }, signal: AbortSignal.any([startup.signal, AbortSignal.timeout(5_000)]),
    });
    if (!registry.ok || !Array.isArray((await registry.json()).skills)) throw new Error("Orbit 工作台未能读取本机技能仓库。");
  }
  await writeFile(`${portFile}.tmp`, String(bff.address().port), { mode: 0o600 });
  await rename(`${portFile}.tmp`, portFile);
  process.send?.({ origin });
}

const booted = start().catch(error => {
  if (closing) return;
  console.error(error);
  const message = error.code === "EADDRINUSE"
    ? "Orbit 工作台使用的本机端口已被占用，请关闭占用该端口的程序后重开 Orbit。"
    : error.message;
  process.exitCode = 1;
  if (process.connected) process.send({ error: message }, () => void stop());
  else void stop();
});
