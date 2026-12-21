import { randomUUID } from "node:crypto";
import type { AgentSpaceBinding, AgentSpaceDetail, AgentSpaceRun, BrowserWorkflowRun, WorkbenchSessionView } from "@orbit/runtime-contracts";
import { expect, it } from "vitest";
import { fixture, login } from "../helpers/saas-identity-fixture.js";
import { createTestDraft } from "../unit/workflows/test-fixtures.js";

it("runs an organization's pinned Agent from private conversations, shares reports and invalidates live runs atomically", async () => {
  const { baseURL, issuer, state, executions, workflowStarts, workflowSnapshots } = await fixture(undefined, false, "restricted", true);
  async function as(subject: string, organizationRoles: Record<string, string[]>) {
    state.subject = subject;
    state.organizationRoles = organizationRoles;
    const { jar, callback } = await login(baseURL, issuer);
    expect(callback.status).toBe(302);
    return (path: string, method = "GET", body?: unknown) => fetch(baseURL + "/api" + path, {
      method, headers: { Cookie: jar.header(), Origin: baseURL, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function data<T>(response: Response, status = 200): Promise<T> {
    expect(response.status, await response.clone().text()).toBe(status);
    return (await response.json()).data;
  }
  const admin = await as("owner", { "org-a": ["admin"] });
  const editor = await as("editor", { "org-a": ["editor"] });
  const runner = await as("runner", { "org-a": ["operator"], "org-b": ["operator"] });
  const noModel = await as("viewer", { "org-a": ["viewer"] });
  state.organization = { beta: { id: "org-b" } };
  const other = await as("other", { "org-b": ["admin"] });
  const publish = async (request: typeof admin, name: string) => {
    const model = await data<{ reference: string }>(await request("/organization-model-connections", "POST", {
      name, provider: "openai", modelId: "test", credential: { name: "fixture", version: 1 },
    }), 201);
    const agent = await data<{ id: string; revision: number }>(await request("/organization-agents", "POST", {
      name, instructions: name, modelReference: model.reference,
    }), 201);
    const version = await data<{ id: string }>(await request(`/organization-agents/${agent.id}/versions`, "POST", { expectedRevision: agent.revision }), 201);
    return { ...agent, versionId: version.id, model: model.reference };
  };
  const v1 = await publish(admin, "汇总 v1");
  const foreign = await publish(other, "其他组织");
  const root = "/organization-agent-spaces";
  const space = `${root}/${(await data<{ id: string }>(await admin(root, "POST", { name: "销售" }), 201)).id}`;
  const separate = `${root}/${(await data<{ id: string }>(await admin(root, "POST", { name: "仓储" }), 201)).id}`;
  const grant = (subject: string, role: string | null) => admin(`${space}/members`, "POST", { subject, role }).then(response => data(response));
  const bind = () => admin(`${space}/agents`, "POST", { versionId: v1.versionId }).then(response => data(response));
  await grant("editor", "editor"); await grant("runner", "runner"); await grant("viewer", "runner");
  expect(await data<AgentSpaceBinding[]>(await admin(`${space}/available-versions`))).toEqual([{ versionId: v1.versionId, name: "汇总 v1", version: 1 }]);
  expect((await admin(`${space}/agents`, "POST", { versionId: foreign.versionId })).status).toBe(404);
  expect((await editor(`${space}/agents`, "POST", { versionId: v1.versionId })).status).toBe(403);
  await bind();
  const v2 = await data<{ revision: number }>(await admin(`/organization-agents/${v1.id}`, "PUT", {
    name: "汇总 v2", instructions: "发布 v2", modelReference: v1.model, expectedRevision: v1.revision,
  }));
  await data(await admin(`/organization-agents/${v1.id}/versions`, "POST", { expectedRevision: v2.revision }), 201);
  const upload = (request: typeof admin, path: string, name: string) => request(`${path}/files`, "POST", { name, csv: "region,sales\nEast,10\n" });
  const file = await data<{ id: string }>(await upload(editor, space, "sales.csv"));
  const outside = await data<{ id: string }>(await upload(admin, separate, "inventory.csv"));
  expect((await upload(runner, space, "denied.csv")).status).toBe(403);
  expect((await other(`${space}/files/${file.id}`)).status).toBe(404);
  const sessions = "/organization-workbench/sessions";
  const create = (request: typeof admin) => request(sessions, "POST", { modelId: "space-csv", workspaceId: space.split("/").at(-1) })
    .then(response => data<WorkbenchSessionView>(response, 201));
  const makeInput = (chat: WorkbenchSessionView, inputIds = [file.id], message = `汇总 ${randomUUID()}`) => ({
    revision: chat.revision, turnId: randomUUID(), message, spaceRun: { versionId: v1.versionId, inputIds },
  });
  const send = (request: typeof admin, chat: WorkbenchSessionView, input = makeInput(chat)) => request(`${sessions}/${chat.id}/messages`, "POST", input);
  const turn = async (chat: WorkbenchSessionView) => (await data<WorkbenchSessionView>(await runner(`${sessions}/${chat.id}`))).turns.at(-1);
  const detail = () => admin(`${space}/workbench`).then(response => data<AgentSpaceDetail>(response));
  const row = async (input: ReturnType<typeof makeInput>) => {
    const id = executions.find(item => item.command.task === input.message)?.command.runId;
    return (await detail()).runs.find(item => item.id === id);
  };
  const denied = await create(noModel);
  expect((await send(noModel, denied)).status).toBe(403);
  const invalid = await create(runner);
  await data(await send(runner, invalid, makeInput(invalid, [outside.id])), 202);
  await expect.poll(async () => (await turn(invalid))?.status).toBe("failed");
  expect(executions).toHaveLength(0);
  const chat = await create(runner), input = makeInput(chat);
  expect(await data(await send(runner, chat, input), 202)).toMatchObject({ replayed: false });
  expect(await data(await send(runner, chat, input), 202)).toMatchObject({ replayed: true });
  await expect.poll(async () => (await turn(chat))?.status).toBe("succeeded");
  const first = await row(input) as AgentSpaceRun;
  expect(first).toMatchObject({ status: "succeeded", versionId: v1.versionId, subject: "runner", sessionId: null, turnId: null });
  expect(executions).toHaveLength(1);
  expect(executions[0]).toMatchObject({ caller: "runner", tenantId: "org-a", command: { reference: v1.model, instructions: ["汇总 v1"] } });
  expect((await admin(`${sessions}/${chat.id}/history`)).status).toBe(404);
  expect(await data(await admin(sessions))).toMatchObject({ items: [] });
  expect(await (await editor(`${space}/files/${first.outputId}`)).text()).toContain("East,10");
  const second = await create(runner), comparison = makeInput(second, [file.id, first.outputId!]);
  await data(await send(runner, second, comparison), 202);
  await expect.poll(async () => (await turn(second))?.status).toBe("succeeded");
  expect(await (await admin(`${space}/files/${(await row(comparison))?.outputId}`)).text()).toContain("East,20,10,100.00");

  async function held(change: (chat: WorkbenchSessionView, input: ReturnType<typeof makeInput>) => Promise<void>, error: string, result = "failed") {
    const calls = executions.length, cancelled = state.cancelledCsv;
    const chat = await create(runner), input = makeInput(chat);
    state.holdCsv = true;
    try {
      await data(await send(runner, chat, input), 202);
      await expect.poll(() => executions.length).toBe(calls + 1);
      await change(chat, input);
      await expect.poll(() => row(input)).toMatchObject({ status: "failed", outputId: null, error });
      await expect.poll(() => state.cancelledCsv).toBe(cancelled + 1);
      await expect.poll(async () => (await turn(chat))?.status).toBe(result);
      expect(await data(await send(runner, chat, input), 202)).toMatchObject({ replayed: true });
      expect(executions).toHaveLength(calls + 1);
    } finally { state.holdCsv = false; }
  }
  await held(async () => { await grant("runner", "viewer"); await grant("runner", "runner"); }, "SPACE_PERMISSION_DENIED");
  await held(async () => { await data(await admin(`${space}/agents/${v1.versionId}`, "DELETE", {})); await bind(); }, "SPACE_AGENT_REMOVED");
  await held(async (chat, input) => { await data(await runner(`${sessions}/${chat.id}/turns/${input.turnId}/cancel`, "POST", {})); }, "SPACE_RUN_CANCELLED", "cancelled");
  const workflow = createTestDraft("file-recycle");
  await data(await admin("/workflows", "POST", { draft: workflow }), 201);
  const { id: versionId } = await data<{ id: string }>(await admin(`/workflows/${workflow.id}/publish`, "POST", { expectedRevision: 0 }), 201);
  await data(await admin(`${space}/workflows`, "POST", { versionId }));
  const workflowChat = await create(runner);
  const workflowInput = { turnId: randomUUID(), revision: workflowChat.revision, message: "使用本期表",
    workflowRun: { versionId, fileIds: [file.id], outputName: "recycled.csv" } };
  const accepted = await data<{ turn: { workflowRun: { runId: string } } }>(await runner(`${sessions}/${workflowChat.id}/messages`, "POST", workflowInput), 202);
  const workflowRunId = accepted.turn.workflowRun.runId;
  await expect.poll(() => workflowStarts.length).toBe(1);

  const deletion = await create(runner), deleteInput = makeInput(deletion, [file.id], "移除本期表");
  await data(await send(runner, deletion, deleteInput), 202);
  await expect.poll(() => row(deleteInput)).toMatchObject({ status: "waiting", deleteId: file.id });
  const decision = `${space}/runs/${(await row(deleteInput))!.id}/decision`;
  expect((await runner(decision, "POST", { approved: true })).status).toBe(403);
  expect(await data(await admin(decision, "POST", { approved: true }))).toMatchObject({
    status: "succeeded", sessionId: null, turnId: null,
  });
  expect((await runner(`${space}/files/${file.id}`)).status).toBe(404);
  const fresh = await create(runner);
  expect((await runner(`${sessions}/${fresh.id}/messages`, "POST", { ...workflowInput, turnId: randomUUID(), revision: fresh.revision })).status).toBe(404);
  await data(await admin(`${space}/files/${file.id}/restore`, "POST", {}));
  expect((await runner(`${space}/files/${file.id}`)).status).toBe(200);
  const workflowRunPath = `/workflow-runs/${workflowRunId}`;
  const resume = await admin(`${workflowRunPath}/resume`, "POST", { interruptId: "pending", idempotencyKey: randomUUID(), action: "approve" });
  expect(resume.status).toBe(409);
  expect(await resume.json()).toMatchObject({ error: { code: "SPACE_WORKFLOW_DATA_REVOKED" } });
  workflowSnapshots.set(workflowRunId, { id: workflowRunId, workflowId: workflow.id, versionId, status: "succeeded", mode: "production",
    createdAt: Date.now(), finishedAt: Date.now(), inputs: {}, nodeRuns: {}, output: { csv: "region,sales\nEast,10\n" } });
  expect(await data<BrowserWorkflowRun>(await admin(workflowRunPath))).toMatchObject({ spaceWorkflow: { invalidated: true } });
  expect((await detail()).files.map(file => file.name)).not.toContain("recycled.csv");

  const before = executions.length;
  const switched = await create(runner), switching = makeInput(switched);
  state.holdCsv = true;
  await data(await send(runner, switched, switching), 202);
  await expect.poll(() => executions.length).toBe(before + 1);
  expect((await runner("/auth/tenant", "POST", { tenantId: "org-b" })).status).toBe(200);
  expect((await runner(`${sessions}/${switched.id}`)).status).toBe(404);
  expect((await runner("/auth/tenant", "POST", { tenantId: "org-a" })).status).toBe(200);
  await expect.poll(() => row(switching)).toMatchObject({ status: "failed", outputId: null, error: "SPACE_PERMISSION_DENIED" });
  await expect.poll(async () => (await turn(switched))?.status).toBe("failed");
}, 30_000);
