import { WORKFLOW_WORKER_API } from "@orbit/runtime-contracts";
import { execFile } from "node:child_process";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { createTestHttpsProxy } from "../../../../scripts/test-https-proxy.mjs";

/** 两条独立的 TLS 连接路径允许只中断一个 Worker。 */
export async function startWorkflowWorkerHttps(root: string, bff: string) {
  const key = join(root, "worker-test.key"), certificate = join(root, "worker-test.crt");
  await promisify(execFile)("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=Orbit Workflow test", "-addext", "subjectAltName=IP:127.0.0.1,DNS:host.docker.internal", "-keyout", key, "-out", certificate]);
  const cleanup: Array<() => Promise<void>> = [];
  async function https() {
    let claims = 0;
    const server = await createTestHttpsProxy(key, certificate, (path: string) => {
      if (path === `${WORKFLOW_WORKER_API}/claim`) claims++;
      return path.startsWith(`${WORKFLOW_WORKER_API}/`) ? bff : undefined;
    });
    cleanup.push(() => new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    }));
    return { port: await listen(server), get claims() { return claims; } };
  }
  async function close() { await Promise.all(cleanup.map(stop => stop())); }
  try {
    const primary = await https();
    const replacement = await https();
    let online = true;
    let stalled = 0;
    const clients = new Set<Socket>();
    const tunnel = createServer({ pauseOnConnect: true }, client => {
      clients.add(client);
      client.once("close", () => clients.delete(client));
      client.on("error", () => client.destroy());
      // 保持 TCP 已连接但不转发握手，覆盖 Worker 自身的请求超时。
      if (!online) { stalled++; return; }
      const upstream = createConnection(primary.port, "127.0.0.1");
      client.once("close", () => upstream.destroy());
      upstream.once("close", () => client.destroy());
      upstream.on("error", () => upstream.destroy());
      client.pipe(upstream).pipe(client);
    });
    const disconnectClients = () => { for (const client of clients) client.destroy(); };
    cleanup.push(() => new Promise<void>(resolve => {
      tunnel.close(() => resolve());
      disconnectClients();
    }));
    const port = await listen(tunnel);
    return {
      certificate,
      primary: {
        url: `https://127.0.0.1:${port}`,
        get claims() { return primary.claims; },
        get stalled() { return stalled; },
        disconnect() { online = false; disconnectClients(); },
        reconnect() { online = true; disconnectClients(); },
      },
      replacement: { url: `https://127.0.0.1:${replacement.port}`, get claims() { return replacement.claims; } },
      close,
    };
  } catch (error) { await close(); throw error; }
}

async function listen(server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Worker HTTPS listener has no TCP port");
  return address.port;
}
