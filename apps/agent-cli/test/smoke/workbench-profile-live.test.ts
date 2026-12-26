import { createServer } from "node:net";
import { expect, it, vi } from "vitest";
import type { WorkbenchSessionView } from "@orbit/runtime-contracts";
import { createBuilderLiveHttp } from "../fixtures/builder-live-http.js";

it.skipIf(!process.env.ORBIT_WORKBENCH_PROFILE_LIVE)("真实主对话与个人资料 API 双向同步昵称并保留简介", async () => {
  const connectionRoot = process.env.ORBIT_WORKBENCH_LIVE_CONNECTION_ROOT;
  const modelId = process.env.ORBIT_WORKBENCH_LIVE_MODEL;
  if (!connectionRoot || !modelId) throw new Error("需要显式模型与连接目录。");
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
  const address = socket.address();
  if (!address || typeof address === "string") throw new Error("无空闲端口。");
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const qa = await createBuilderLiveHttp(connectionRoot, address.port, {
    ORBIT_WORKBENCH_BFF_URL: `http://127.0.0.1:${address.port}`,
  });
  try {
    const initial = { displayName: "初始昵称", description: "本地工作台资料联动验收" };
    const saved = { ...initial, displayName: "验收用户" };
    await qa.api("/api/profile", initial, "PUT");
    let view = await qa.api<WorkbenchSessionView>("/api/workbench/sessions", { modelId });
    const path = `/api/workbench/sessions/${view.id}`;

    async function turn(message: string) {
      const turnId = crypto.randomUUID();
      await qa.api(`${path}/messages`, { turnId, revision: view.revision, message });
      await vi.waitFor(async () => {
        view = await qa.api(path);
        const current = view.turns.find(item => item.id === turnId);
        expect(current?.status).toBeDefined();
        expect(current?.status).not.toBe("running");
      }, { timeout: 60000, interval: 300 });
      const current = view.turns.find(item => item.id === turnId);
      expect(current?.status, JSON.stringify(current?.error)).toBe("succeeded");
      return { reply: current?.reply, operations: view.operations.filter(item => item.turnId === turnId) };
    }

    const query = await turn("我现在设置的昵称和简介是什么？");
    expect(query.operations).toEqual([expect.objectContaining({ tool: "get_my_profile", status: "succeeded", result: { profile: initial } })]);
    expect(query.reply).toContain(initial.displayName);
    expect(query.reply).toContain(initial.description);

    const update = await turn("请把我在 Orbit 的昵称改成『验收用户』，简介保留。");
    expect(update.operations).toContainEqual(expect.objectContaining({ tool: "get_my_profile", status: "succeeded" }));
    expect(update.operations).toContainEqual(expect.objectContaining({ tool: "update_my_display_name", status: "succeeded", result: { profile: saved } }));
    expect(update.reply).toContain(saved.displayName);
    expect(await qa.api("/api/profile")).toMatchObject({ profile: saved });

    await qa.api("/api/profile", { displayName: initial.displayName, expected: { displayName: saved.displayName } }, "PUT");
    const queryAgain = await turn("我刚从设置页又改了一次，请查一下我现在的昵称和简介。");
    expect(queryAgain.operations).toEqual([expect.objectContaining({ tool: "get_my_profile", status: "succeeded", result: { profile: initial } })]);
    expect(queryAgain.reply).toContain(initial.displayName);
    expect(queryAgain.reply).toContain(initial.description);
  } finally {
    await qa.close();
  }
}, 200000);
