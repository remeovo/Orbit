import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("真实 BFF 进程崩溃后回合为 interrupted，旧请求不能重发，成功历史与方案保留", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-builder-restart-"));
  const children: ChildProcess[] = [];
  let modelCalls = 0;
  const upstream = createServer(async (req, res) => {
    const path = new URL(req.url!, "http://local").pathname;
    res.setHeader("Content-Type", "application/json");
    if (path === "/model-connections") { res.end(JSON.stringify({ connections: [{ reference: "qa", name: "QA" }] })); return; }
    if (path === "/agent-builder/turn") {
      for await (const _chunk of req) { /* 接收完整请求后保持模型响应活动。 */ }
      modelCalls++; res.setHeader("Content-Type", "application/x-ndjson"); res.flushHeaders(); return;
    }
    res.end("{}");
  });
  await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const address = upstream.address(); if (!address || typeof address === "string") throw new Error("upstream address");
  async function start() {
    const source = `import { createBffHttpServer } from './src/server.ts';
      const server = await createBffHttpServer({agentBaseUrl:${JSON.stringify(`http://127.0.0.1:${address.port}`)},filePath:${JSON.stringify(join(root, "state.json"))},workflowDataRoot:${JSON.stringify(join(root, "workflows"))},skillDataRoot:${JSON.stringify(join(root, "skills"))},skillsRoot:${JSON.stringify(join(root, "builtin"))},registryServiceUrl:'',remoteRegistryUrl:${JSON.stringify(join(root, "registry.json"))}});
      server.listen(0,'127.0.0.1',()=>console.log('QA_BASE='+JSON.stringify(server.address())));`;
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", source], {
      cwd: fileURLToPath(new URL("../..", import.meta.url)), stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NODE_ENV: "test", BFF_MODE: "local", AGENT_SERVICE_TOKEN: "qa-service-token-0123456789abcdef0123456789abcdef" },
    });
    children.push(child);
    const base = await new Promise<string>((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error(`BFF startup timed out: ${output}`)), 10000);
      child.stdout!.on("data", chunk => {
        output += chunk;
        const match = output.match(/QA_BASE=(\{[^\n]+\})/);
        if (match) { clearTimeout(timer); resolve(`http://127.0.0.1:${JSON.parse(match[1]!).port}`); }
      });
      child.stderr!.on("data", chunk => { output += chunk; });
      child.once("error", error => { clearTimeout(timer); reject(error); });
      child.once("exit", code => { clearTimeout(timer); reject(new Error(`BFF exited ${code}: ${output}`)); });
    });
    return { base, child };
  }
  async function stop(child: ChildProcess) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit"); child.kill("SIGKILL"); await exited;
  }
  try {
    let host = await start();
    const request = (path: string, body?: unknown) => fetch(host.base + path, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const created = await (await request("/api/agent-builder/sessions", { modelId: "qa" })).json();
    const session = created.data;
    const payload = { revision: 0, modelId: "qa", message: "保持原方案", turnId: "crashed" };
    const response = await request(`/api/agent-builder/sessions/${session.id}/messages`, payload);
    const ended = response.text().catch(() => "connection closed");
    await expect.poll(() => modelCalls).toBe(1);
    expect((await (await request(`/api/agent-builder/sessions/${session.id}/turns/crashed`)).json()).data.status).toBe("running");
    await stop(host.child); await ended;
    host = await start();
    const restored = (await (await request(`/api/agent-builder/sessions/${session.id}`)).json()).data;
    expect(restored.turns[0]).toMatchObject({ status: "interrupted", error: { code: "BUILDER_INTERRUPTED" } });
    expect(restored.plan).toEqual(session.plan); expect(restored.messages).toEqual([]); expect(restored.revision).toBe(0);
    const replay = await request(`/api/agent-builder/sessions/${session.id}/messages`, payload);
    expect(await replay.text()).toContain("BUILDER_TURN_FINISHED"); expect(modelCalls).toBe(1);
    expect((await (await request(`/api/agent-builder/sessions/${session.id}/turns/crashed/cancel`, {})).json()).data.status).toBe("interrupted");
  } finally {
    for (const child of children) await stop(child);
    upstream.closeAllConnections(); await new Promise<void>(resolve => upstream.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 25000);
