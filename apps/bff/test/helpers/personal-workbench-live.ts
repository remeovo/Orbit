import { randomUUID } from "node:crypto";
import type { AgentSpace, AgentSpaceDetail, AgentSpaceFile, AgentSpaceRun, WorkbenchSessionView } from "@orbit/runtime-contracts";
import { expect } from "vitest";
import type { startModelProvider } from "../../../agent-cli/test/fixtures/model-provider.js";

export type PersonalAccountRequest = (path: string, method?: string, body?: unknown) => Promise<Response>;

/** 在真实 Agent 和模型代理上同步等待请求开始，再触发权限和服务生命周期变化。 */
export async function verifyPersonalWorkbench(owner: PersonalAccountRequest, member: PersonalAccountRequest, memberId: string,
  reference: string, versionId: string, restartBff: () => Promise<void>, provider: Awaited<ReturnType<typeof startModelProvider>>) {
  const data = async <T>(response: Response, status = 200): Promise<T> => {
    expect(response.status, await response.clone().text()).toBe(status);
    return (await response.json()).data;
  };
  const sessions = "personal-workbench/sessions";
  const workspace = await data<AgentSpace>(await owner("agent-spaces", "POST", { name: "个人主对话" }));
  const path = `agent-spaces/${workspace.id}`;
  const bind = () => owner(`${path}/agents`, "POST", { versionId }).then(response => data(response));
  const changeRole = (role: "runner" | "viewer" | null) => owner(`${path}/members`, "POST", { subject: memberId, role }).then(response => data(response));
  await bind(); await changeRole("runner");
  const upload = (name: string, sales: number) => owner(`${path}/files`, "POST", { name, csv: `region,sales\nEast,${sales}\n` }).then(response => data<AgentSpaceFile>(response));
  const detail = () => member(path).then(response => data<AgentSpaceDetail>(response));
  const prior = await upload("previous.csv", 30);
  const now = await upload("current.csv", 33);
  const create = (account: PersonalAccountRequest, modelId = "space-csv") => account(sessions, "POST", { workspaceId: workspace.id, modelId })
    .then(response => data<WorkbenchSessionView>(response, 201));
  const start = async (account: PersonalAccountRequest, chat: WorkbenchSessionView, task: string, inputIds?: string[]) => {
    const endpoint = `${sessions}/${chat.id}`;
    const input = { message: task, revision: chat.revision, turnId: randomUUID(), ...(inputIds ? { spaceRun: { versionId, inputIds } } : {}) };
    const submit = () => account(`${endpoint}/messages`, "POST", input).then(response => data<{ replayed: boolean }>(response, 202));
    expect(await submit()).toMatchObject({ replayed: false });
    const view = () => account(endpoint).then(response => data<WorkbenchSessionView>(response));
    const turn = async () => (await view()).turns.find(item => item.id === input.turnId);
    const row = async () => (await detail()).runs.find(item => item.turnId === input.turnId);
    return { submit, view, turn, row, stop: () => account(`${endpoint}/turns/${input.turnId}/cancel`, "POST", {}) };
  };
  const settled = (read: () => Promise<unknown>, value: unknown) => expect.poll(read, { timeout: 35_000, interval: 500 }).toMatchObject(value);
  const csv = async (account: PersonalAccountRequest, task: string, files: string[], status: AgentSpaceRun["status"] = "succeeded") => {
    const run = await start(account, await create(account), task, files);
    await settled(run.row, { status });
    return (await run.row())!;
  };
  const text = await start(owner, await create(owner, reference), "个人普通对话");
  await settled(text.turn, { status: "succeeded", reply: "这是一条个人回复" });
  const followUp = await start(owner, await text.view(), "继续个人普通对话");
  await settled(followUp.turn, { status: "succeeded", reply: "这是一条个人回复" });
  expect(JSON.stringify(provider.requests.at(-1)?.body)).toContain("这是一条个人回复");
  const summary = await csv(member, "汇总上期", [prior.id]);
  const comparison = await csv(member, "环比本期与历史", [now.id, summary.outputId!]);
  const reportPath = `${path}/files/${comparison.outputId}`;
  const assertReport = async () => expect(await (await member(reportPath)).text()).toContain("East,33,30,10.00");
  await assertReport();
  const reject = await csv(member, "删除当前输入", [now.id], "waiting");
  expect((await member(`${path}/runs/${reject.id}/decision`, "POST", { approved: true })).status).toBe(403);
  await data(await owner(`${path}/runs/${reject.id}/decision`, "POST", { approved: false }));
  expect((await member(`${path}/files/${now.id}`)).status).toBe(200);
  const deletion = await csv(member, "删除当前输入", [now.id], "waiting");

  async function duringRun(act: (run: Awaited<ReturnType<typeof start>>) => Promise<void>, error: string, turnStatus = "failed") {
    const calls = provider.requests.length;
    const interrupted = provider.state.interruptedResponses;
    provider.state.hold = true;
    try {
      const run = await start(member, await create(member), "汇总执行中", [now.id]);
      await settled(run.row, { status: "running" });
      await expect.poll(() => provider.requests.length, { timeout: 15_000 }).toBe(calls + 1);
      expect(await run.submit()).toMatchObject({ replayed: true });
      await act(run);
      await settled(run.row, { status: "failed", outputId: null, error });
      await settled(run.turn, { status: turnStatus });
      expect(await run.submit()).toMatchObject({ replayed: true });
      await expect.poll(() => provider.state.interruptedResponses).toBe(interrupted + 1);
      expect(provider.requests).toHaveLength(calls + 1);
      const row = await run.row();
      expect((await detail()).files.some(file => file.runId === row?.id)).toBe(false);
    } finally { provider.state.hold = false; }
  }
  await duringRun(async () => { await changeRole(null); await changeRole("runner"); }, "SPACE_PERMISSION_DENIED");
  await duringRun(async () => { await data(await owner(`${path}/agents/${versionId}`, "DELETE")); await bind(); }, "SPACE_AGENT_REMOVED");
  await duringRun(async () => {
    await data(await owner(`${path}/runs/${deletion.id}/decision`, "POST", { approved: true }));
    expect((await member(`${path}/files/${now.id}`)).status).toBe(404);
    await data(await owner(`${path}/files/${now.id}/restore`, "POST", {}));
  }, "SPACE_FILE_NOT_FOUND");
  await duringRun(async run => { await data(await run.stop()); }, "SPACE_RUN_CANCELLED", "cancelled");
  await duringRun(async () => { await restartBff(); }, "SPACE_RUN_INTERRUPTED", "interrupted");
  await assertReport();
  expect((await csv(member, "重启后汇总", [now.id])).outputId).toBeTruthy();
}
