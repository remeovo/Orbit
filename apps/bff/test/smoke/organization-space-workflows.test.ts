import { randomUUID } from "node:crypto";
import type { OrganizationAgentSpace, SpaceWorkflowBinding, SpaceWorkflowVersionPage, WorkbenchSessionView } from "@orbit/runtime-contracts";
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
