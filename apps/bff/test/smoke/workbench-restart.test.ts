import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("真实 BFF 进程被杀后，启动恢复只标记中断并保留成功记录与产物", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-workbench-restart-"));
  const children: ChildProcess[] = [];
  async function start(seed: boolean) {
    // W1 没有公开执行接口，测试仅通过内部状态服务布置已提交活动回合，不添加测试生产路由。
    const source = `
      import { createBffHttpServer } from './src/server.ts';
      import { WorkflowDatabase } from './src/storage/workflow-database.ts';
      import { WorkbenchRepository } from './src/workbench/workbench.repository.ts';
      import { WorkbenchStateService } from './src/workbench/workbench-state.service.ts';
      const options = ${JSON.stringify({ agentBaseUrl: "http://127.0.0.1:9999", filePath: join(root, "state.json"), workflowDataRoot: join(root, "workflows"), skillDataRoot: join(root, "skills"), skillsRoot: join(root, "builtin"), remoteRegistryUrl: join(root, "registry.json"), registryServiceUrl: "" })};
      const server = await createBffHttpServer({ ...options, fetchImpl: async () => { throw new Error('W1 must not call Runtime'); } });
      let sessionId;
      if (${seed}) {
        const db = new WorkflowDatabase(options), state = new WorkbenchStateService(new WorkbenchRepository(db));
        const session = state.create({modelId:'qa'}); sessionId=session.id;
        state.begin(session.id,{turnId:'saved',revision:0,message:'先记录结果'});
        state.linkResource(session.id,'saved',{type:'agent',id:'kept-card'});
        state.complete(session.id,'saved',{reply:'已记录'});
        state.begin(session.id,{turnId:'active',revision:state.get(session.id).revision,message:'继续设计'});
        state.createTask(session.id,'active',{id:'task',kind:'agent-design',goal:'新方案'});
        state.recordOperation({id:'unfinished',sessionId:session.id,turnId:'active',tool:'create_agent',requestFingerprint:'hash',arguments:{name:'候选'},reservedId:'reserved-card',status:'running',resources:[],createdAt:1,updatedAt:1});
        db.onModuleDestroy();
      }
      server.listen(0,'127.0.0.1',()=>console.log('QA_READY='+JSON.stringify({port:server.address().port,sessionId})));`;
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", source], {
      cwd: fileURLToPath(new URL("../..", import.meta.url)), stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NODE_ENV: "test", BFF_MODE: "local", AGENT_SERVICE_TOKEN: "qa-service-token-0123456789abcdef0123456789abcdef" },
    });
    children.push(child);
    return new Promise<{ base: string; child: ChildProcess; sessionId?: string }>((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error(`BFF startup timed out: ${output}`)), 10000);
      child.stdout!.on("data", chunk => {
        output += chunk;
        const match = output.match(/QA_READY=(\{[^\n]+\})/);
        if (match) { clearTimeout(timer); const ready = JSON.parse(match[1]!); resolve({ base: `http://127.0.0.1:${ready.port}`, child, sessionId: ready.sessionId }); }
      });
      child.stderr!.on("data", chunk => { output += chunk; });
      child.once("error", error => { clearTimeout(timer); reject(error); });
      child.once("exit", code => { clearTimeout(timer); reject(new Error(`BFF exited ${code}: ${output}`)); });
    });
  }
  async function kill(child: ChildProcess) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit"); child.kill("SIGKILL"); await exited;
  }
  try {
    let host = await start(true);
    const id = host.sessionId!;
    const get = async (path: string) => (await (await fetch(host.base + `/api/workbench/sessions/${id}${path}`)).json()).data;
    const running = await get(""); expect(running.turns.at(-1).status).toBe("running");
    await kill(host.child); host = await start(false);
    const restored = await get("");
    expect(restored.turns[0]).toEqual(running.turns[0]);
    expect(restored.turns[1]).toMatchObject({ id: "active", status: "interrupted", error: { code: "WORKBENCH_INTERRUPTED" } });
    expect(restored.operations[0]).toMatchObject({ id: "unfinished", status: "reconciliation_required", reservedId: "reserved-card" });
    expect(restored.tasks[0]).toMatchObject({ id: "task", status: "interrupted" });
    expect(restored.resources).toEqual([{ type: "agent", id: "kept-card" }]);
    const events = await get(`/events?after=${running.lastSequence}`);
    expect(events.items.map((event: { sequence: number }) => event.sequence)).toEqual([1, 2, 3, 4, 5].map(offset => running.lastSequence + offset));
    expect(await get("")).toEqual(restored);
  } finally { for (const child of children) await kill(child); await rm(root, { recursive: true, force: true }); }
}, 25000);
