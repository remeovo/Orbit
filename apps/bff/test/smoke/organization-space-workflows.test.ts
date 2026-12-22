import { randomUUID } from "node:crypto";
import type { AgentSpaceFile, BrowserWorkflowRun, OrganizationAgentSpace, SpaceWorkflowBinding, SpaceWorkflowVersionPage, WorkbenchSessionView } from "@orbit/runtime-contracts";
import { expect, it } from "vitest";
import { fixture, login } from "../helpers/saas-identity-fixture.js";
import { createTestDraft } from "../unit/workflows/test-fixtures.js";

it("binds only published versions in the current organization and launches a pinned Workflow through a private conversation", async () => {
  const { baseURL, issuer, state, workflowStarts } = await fixture(undefined, false, "restricted", true);
  async function as(subject: string, tenant: "alpha" | "beta", roles: string[]) {
    const tenantId = tenant === "alpha" ? "org-a" : "org-b";
    state.subject = subject;
    state.organization = { [tenant]: { id: tenantId } };
    state.organizationRoles = { [tenantId]: roles };
    const { jar, callback } = await login(baseURL, issuer);
    expect(callback.status).toBe(302);
    return (path: string, method = "GET", input?: unknown) => fetch(`${baseURL}/api${path}`, {
      method, headers: { Cookie: jar.header(), Origin: baseURL, "Content-Type": "application/json" },
      body: input === undefined ? undefined : JSON.stringify(input),
    });
  }
  async function data<T>(response: Response, status = 200): Promise<T> {
    expect(response.status, await response.clone().text()).toBe(status);
    return (await response.json()).data;
  }
  const owner = await as("owner", "alpha", ["admin"]);
  const member = await as("member", "alpha", ["operator"]);
  const outsider = await as("outsider", "alpha", ["viewer"]);
  const foreign = await as("other-owner", "beta", ["admin"]);
  const root = "/organization-agent-spaces";
  const space = `${root}/${(await data<OrganizationAgentSpace>(await owner(root, "POST", { name: "销售" }), 201)).id}`;
  const grant = (subject: string, role: "runner" | "viewer") => owner(`${space}/members`, "POST", { subject, role }).then(response => data(response));
  await grant("member", "runner");
  const bindings = `${space}/workflows`;
  const versions = `${space}/available-workflow-versions`;
  const draft = { ...createTestDraft("sales"), name: "销售初版" };
  const workflow = `/workflows/${draft.id}`;
  const publish = (actor: typeof owner, revision: number) => actor(`${workflow}/publish`, "POST", { expectedRevision: revision })
    .then(response => data<{ id: string }>(response, 201));
  await data(await owner("/workflows", "POST", { draft }), 201);
  await data(await foreign("/workflows", "POST", { draft: { ...draft, name: "其他组织" } }), 201);
  const foreignVersion = await publish(foreign, 0);
  expect(await data(await owner(versions))).toEqual({ items: [] });
  expect((await owner(bindings, "POST", { versionId: draft.id })).status).toBe(404);
  expect((await owner(bindings, "POST", { versionId: foreignVersion.id })).status).toBe(404);
  const version = await publish(owner, 0);
  const first = { workflowId: draft.id, versionId: version.id, name: draft.name, version: 1 };
  expect(await data(await owner(versions))).toEqual({ items: [first] });
  expect(await data(await owner(`${versions}?cursor=${version.id}`))).toEqual({ items: [] });
  expect((await owner(`${versions}?cursor=${foreignVersion.id}`)).status).toBe(400);
  expect((await member(versions)).status).toBe(403);
  expect((await outsider(bindings)).status).toBe(404);
  expect((await foreign(bindings)).status).toBe(404);
  expect((await member(bindings, "POST", { versionId: version.id })).status).toBe(403);
  const bind = () => owner(bindings, "POST", { versionId: version.id }).then(response => data(response));
  expect(await Promise.all([bind(), bind()])).toEqual([first, first]);
  expect(await data<SpaceWorkflowBinding[]>(await member(bindings))).toEqual([first]);
  expect(await data(await owner(versions))).toEqual({ items: [] });

  await data(await owner(workflow, "PUT", { draft: { ...draft, name: "销售新版" }, expectedRevision: 0 }));
  const second = await publish(owner, 1);
  expect(await data(await owner(versions))).toEqual({ items: [{ workflowId: draft.id, versionId: second.id, name: "销售新版", version: 2 }] });
  expect(await data(await member(bindings))).toEqual([first]);
  const sessions = "/organization-workbench/sessions";
  const create = (actor: typeof member) => actor(sessions, "POST", { modelId: "space-csv", workspaceId: space.split("/").at(-1) })
    .then(response => data<WorkbenchSessionView>(response, 201));
  const chat = await create(member);
  const messages = `/organization-workbench/sessions/${chat.id}/messages`;
  const input = { turnId: randomUUID(), revision: chat.revision, message: "私有备注", workflowRun: { versionId: version.id, inputs: { period: "2026-12" } } };
  expect((await owner(messages, "POST", input)).status).toBe(404);
  expect((await member(messages, "POST", { ...input, workflowRun: { versionId: second.id } })).status).toBe(404);
  expect((await member(messages, "POST", { ...input, spaceRun: { versionId: version.id, inputIds: ["file"] } })).status).toBe(400);
  await grant("outsider", "runner");
  const denied = await create(outsider);
  expect((await outsider(`${sessions}/${denied.id}/messages`, "POST", { ...input, revision: denied.revision })).status).toBe(403);
  await grant("member", "viewer");
  expect((await member(messages, "POST", input)).status).toBe(403);
  await grant("member", "runner");
  expect(workflowStarts).toEqual([]);
  const accepted = await data<{ turn: { workflowRun: { runId: string; versionId: string } } }>(await member(messages, "POST", input), 202);
  expect(accepted.turn.workflowRun).toMatchObject({ runId: expect.any(String), versionId: version.id });
  expect(await data(await member(messages, "POST", input), 202)).toMatchObject({ replayed: true, turn: { workflowRun: accepted.turn.workflowRun } });
  expect((await member(messages, "POST", { ...input, message: "另一条备注" })).status).toBe(409);
  await expect.poll(async () => (await data<WorkbenchSessionView>(await member(`${sessions}/${chat.id}`))).turns.at(-1))
    .toMatchObject({ status: "failed", error: { code: "WORKBENCH_WORKFLOW_START_UNCONFIRMED" }, workflowRun: accepted.turn.workflowRun });
  expect(workflowStarts).toEqual([expect.objectContaining({
    workflow: expect.objectContaining({ id: version.id, version: 1 }), inputs: { period: "2026-12" }, run_id: accepted.turn.workflowRun.runId,
  })]);
  expect(JSON.stringify(workflowStarts)).not.toContain(input.message);
  expect((await member(`${bindings}/${version.id}`, "DELETE")).status).toBe(403);
  await data(await owner(`${bindings}/${version.id}`, "DELETE"));
  expect(await data(await member(bindings))).toEqual([]);
  expect((await owner(`${workflow}/versions/${version.id}`)).status).toBe(200);
  for (let index = 0; index < 30; index++) await publish(owner, 1);
  const page = await data<SpaceWorkflowVersionPage>(await owner(versions));
  expect(page.items).toHaveLength(30);
  expect(page.nextCursor).toBe(page.items[29].versionId);
  const remaining = await data<SpaceWorkflowVersionPage>(await owner(`${versions}?cursor=${page.nextCursor}`));
  expect(remaining.items).toHaveLength(2);
  expect(new Set([...page.items, ...remaining.items].map(item => item.versionId)).size).toBe(32);
  expect(remaining.nextCursor).toBeUndefined();
});


it("keeps referenced files and derived outputs inside the authorized space and writes one artifact", async () => {
  const { baseURL, issuer, state, workflowStarts, workflowSnapshots, workflowCancellations } = await fixture(undefined, false, "restricted", true);
  async function as(subject: string, roles: string[], tenantId = "org-a") {
    state.subject = subject;
    state.organization = { team: { id: tenantId } };
    state.organizationRoles = { [tenantId]: roles };
    const { jar, callback } = await login(baseURL, issuer);
    expect(callback.status).toBe(302);
    return (path: string, method = "GET", input?: unknown) => fetch(`${baseURL}/api${path}`, {
      method, headers: { Cookie: jar.header(), Origin: baseURL, "Content-Type": "application/json" },
      body: input === undefined ? undefined : JSON.stringify(input),
    });
  }
  async function data<T>(response: Response, status = 200): Promise<T> {
    expect(response.status, await response.clone().text()).toBe(status);
    return (await response.json()).data;
  }
  const owner = await as("owner", ["admin"]);
  const runner = await as("runner", ["operator"]);
  const approver = await as("approver", ["approver"]);
  const outsider = await as("outsider", ["approver"]);
  const foreign = await as("foreign", ["admin"], "org-b");
  const root = "/organization-agent-spaces";
  const makeSpace = (name: string) => owner(root, "POST", { name }).then(response => data<OrganizationAgentSpace>(response, 201));
  const spaceId = (await makeSpace("销售")).id;
  const space = `${root}/${spaceId}`;
  const other = `${root}/${(await makeSpace("仓库")).id}`;
  const grant = (subject: string, role: "runner" | "viewer" | null) => owner(`${space}/members`, "POST", { subject, role }).then(response => data(response));
  await grant("runner", "runner");
  await grant("approver", "viewer");
  const upload = (path: string) => owner(`${path}/files`, "POST", { name: "sales.csv", csv: "name,total\nEast,30\n" })
    .then(response => data<AgentSpaceFile>(response));
  const file = await upload(space), otherFile = await upload(other);
  const draft = createTestDraft("file-workflow");
  await data(await owner("/workflows", "POST", { draft }), 201);
  const { id: versionId } = await data<{ id: string }>(await owner(`/workflows/${draft.id}/publish`, "POST", { expectedRevision: 0 }), 201);
  await data(await owner(`${space}/workflows`, "POST", { versionId }));
  const sessions = "/organization-workbench/sessions";
  async function chat() {
    const session = await data<WorkbenchSessionView>(await runner(sessions, "POST", { modelId: "space-csv", workspaceId: spaceId }), 201);
    return { message: "运行销售工作流", turnId: randomUUID(), revision: session.revision, url: `${sessions}/${session.id}` };
  }
  const first = await chat();
  const { url, ...message } = first;
  const input = { ...message, workflowRun: { versionId, fileIds: [file.id], outputName: "report.csv", inputs: { period: 1 } } };
  expect((await runner(`${url}/messages`, "POST", { ...input, workflowRun: { ...input.workflowRun, fileIds: [otherFile.id] } })).status).toBe(404);
  expect((await runner(`${url}/messages`, "POST", { ...input, workflowRun: { ...input.workflowRun, inputs: { spaceFiles: [] } } })).status).toBe(400);
  expect(workflowStarts).toEqual([]);
  type Receipt = { turn: { workflowRun: { runId: string } }; replayed: boolean };
  const { turn } = await data<Receipt>(await runner(`${url}/messages`, "POST", input), 202);
  const id = turn.workflowRun.runId;
  await expect.poll(() => workflowStarts.length).toBe(1);
  expect(workflowStarts[0]).toMatchObject({ run_id: id, inputs: { period: 1, spaceFiles: [{ id: file.id, name: "sales.csv", csv: "name,total\nEast,30\n" }] } });
  expect(await data(await runner(`${url}/messages`, "POST", input), 202)).toMatchObject({ replayed: true, turn: { workflowRun: turn.workflowRun } });
  const snapshot = { id, workflowId: draft.id, versionId, mode: "production", status: "succeeded", createdAt: Date.now(), finishedAt: Date.now(), inputs: {}, nodeRuns: {}, output: { csv: "name,total\nEast,30\n" } } as const;
  workflowSnapshots.set(id, snapshot);
  expect((await outsider(`/workflow-runs/${id}`)).status).toBe(404);
  expect((await outsider(`/workflow-runs/${id}/events`)).status).toBe(404);
  expect((await outsider(`/workflow-runs/${id}/resume`, "POST", { interruptId: "int", action: "approve", idempotencyKey: "once" })).status).toBe(404);
  expect((await foreign(`/workflow-runs/${id}`)).status).toBe(404);
  expect(await data(await outsider(`/workflow-runs?workflowId=${draft.id}&limit=10`))).toEqual({ items: [] });
  // 用户尚未打开运行详情，调度器也应把终态产物写回空间。
  await expect.poll(async () => (await data<AgentSpaceFile[]>(await owner(`${space}/files`))).find(item => item.workflowRunId === id),
    { timeout: 10_000, interval: 250 }).toMatchObject({ name: "report.csv" });
  const results = await Promise.all([runner, approver, owner].map(actor => actor(`/workflow-runs/${id}`).then(response => data<BrowserWorkflowRun>(response))));
  const artifact = results[0].spaceWorkflow?.artifact;
  expect(artifact).toMatchObject({ name: "report.csv", id: expect.any(String) });
  expect(results[0].spaceWorkflow).toMatchObject({ inputFileIds: [file.id], requestedOutputName: "report.csv" });
  expect(results.map(run => run.spaceWorkflow?.artifact)).toEqual([artifact, artifact, artifact]);
  expect(await (await runner(`${space}/files/${artifact!.id}`)).text()).toBe(snapshot.output.csv);
  expect((await outsider(`${space}/files/${artifact!.id}`)).status).toBe(404);

  const second = await chat();
  const { url: next, ...nextMessage } = second;
  const nextInput = { ...nextMessage, workflowRun: { ...input.workflowRun, outputName: "blocked.csv" } };
  const blocked = (await data<Receipt>(await runner(`${next}/messages`, "POST", nextInput), 202)).turn.workflowRun.runId;
  await expect.poll(() => workflowStarts.length).toBe(2);
  await grant("runner", "viewer");
  await grant("runner", "runner");
  workflowSnapshots.set(blocked, { ...snapshot, id: blocked });
  const invalidated = await data<BrowserWorkflowRun>(await owner(`/workflow-runs/${blocked}`));
  expect(invalidated).toMatchObject({ status: "succeeded", spaceWorkflow: { invalidated: true }, inputs: {}, nodeRuns: {} });
  expect(invalidated.spaceWorkflow?.inputFileIds).toBeUndefined();
  expect(invalidated.spaceWorkflow?.requestedOutputName).toBeUndefined();
  expect(invalidated.output).toBeUndefined();
  const third = await chat();
  const { url: cancelURL, ...cancelMessage } = third;
  const cancelled = (await data<Receipt>(await runner(`${cancelURL}/messages`, "POST", { ...cancelMessage, workflowRun: { versionId, fileIds: [file.id] } }), 202)).turn.workflowRun.runId;
  await expect.poll(() => workflowStarts.length).toBe(3);
  workflowSnapshots.set(cancelled, { ...snapshot, id: cancelled, status: "waiting", finishedAt: undefined, output: undefined });
  await data(await owner(`${space}/workflows/${versionId}`, "DELETE"));
  await data(await owner(`${space}/workflows`, "POST", { versionId }));
  await expect.poll(() => workflowCancellations, { timeout: 8_000 }).toEqual([cancelled]);
  expect(await data(await owner(`/workflow-runs/${cancelled}`))).toMatchObject({ status: "cancelled", spaceWorkflow: { invalidated: true } });
  const files = await data<AgentSpaceFile[]>(await owner(`${space}/files`));
  expect(files.map(item => item.name).sort()).toEqual(["report.csv", "sales.csv"]);
}, 30_000);
