import { join } from "node:path";
import Database from "better-sqlite3";
import type { BrowserWorkflowApprovalPage } from "@orbit/runtime-contracts";
import type { WorkflowRunSnapshot } from "@orbit/workflow-core";
import { expect, it } from "vitest";
import { fixture, login } from "../helpers/saas-identity-fixture.js";

it("lists live pending approvals across workflows with keyset pagination and tenant and account isolation", async () => {
  const { baseURL, issuer, state, root, workflowSnapshots } = await fixture(undefined, false, undefined, true);
  async function as(subject: string, role: string, tenant = "org-a") {
    state.subject = subject;
    state.organization = { team: { id: tenant } };
    state.organizationRoles = { [tenant]: [role] };
    const { jar, callback } = await login(baseURL, issuer);
    expect(callback.status).toBe(302);
    return (cursor?: string) => fetch(`${baseURL}/api/workflow-approvals${cursor ? `?${new URLSearchParams({ cursor })}` : ""}`,
      { headers: { Cookie: jar.header() } });
  }
  async function read(response: Response): Promise<BrowserWorkflowApprovalPage> {
    expect(response.status, await response.clone().text()).toBe(200);
    return (await response.json()).data;
  }
  const approver = await as("reviewer", "approver");
  const viewer = await as("viewer", "viewer");
  const external = await as("other", "approver", "org-b");
  const createdAt = Date.now();
  const db = new Database(join(root, "sops", "workflows.sqlite"), { fileMustExist: true });
  try {
    const insert = db.prepare(`insert into workflow_runs(issuer,tenant_id,id,workflow_id,mode,status,input_json,created_at,initiated_by)
      values (?,?,?,?,'production','running','{}',?,?)`);
    const deadline = createdAt + 60_000;
    const add = (id: string, workflowId: string, initiatedBy: string | null, tenantId = "org-a", expiry = deadline) => {
      const run: WorkflowRunSnapshot = {
        id, workflowId, createdAt, mode: "production", status: "waiting", inputs: { csv: "sensitive-input" }, nodeRuns: {},
        waiting: { nodeId: "approval", reason: "approval", waiting: { kind: "approval", interruptId: id, approvalRequestId: id,
          deadline: expiry, decisionSchema: {}, displayFields: [{ id: "summary", label: "摘要", value: "sensitive-text" }] } },
      };
      insert.run(issuer, tenantId, id, workflowId, createdAt, initiatedBy);
      workflowSnapshots.set(id, run);
    };
    for (let i = 0; i < 11; i++) add(`run-${String(i).padStart(2, "0")}`, i % 2 ? "sales" : "inventory", "operator");
    add("self", "sales", "reviewer");
    add("unknown-initiator", "sales", null);
    add("expired", "sales", "operator", "org-a", createdAt - 1);
    add("foreign", "sales", "operator", "org-b");
    insert.run(issuer, "org-a", "missing-upstream", "sales", createdAt, "operator");
    db.prepare("update workflow_runs set status='queued' where issuer=? and tenant_id='org-a' and id='missing-upstream'").run(issuer);

    expect((await fetch(`${baseURL}/api/workflow-approvals`)).status).toBe(401);
    expect((await viewer()).status).toBe(403);
    expect((await approver("invalid cursor")).status).toBe(400);
    const first = await read(await approver());
    expect(first.items.map(item => item.id)).toEqual(Array.from({ length: 10 }, (_, i) => `run-${String(10 - i).padStart(2, "0")}`));
    expect(first.nextCursor).toBeTruthy();
    expect(first.items[0]).toEqual({ id: "run-10", workflowId: "inventory", workflowName: "inventory", createdAt, deadline });
    expect(JSON.stringify(first)).not.toContain("sensitive");
    const last = await read(await approver(first.nextCursor));
    expect(last.items.map(item => item.id)).toEqual(["run-00"]);
    expect(last.nextCursor).toBeUndefined();
    expect(last.statusRefreshIncomplete).toBe(true);
    expect((await read(await external())).items.map(item => item.id)).toEqual(["foreign"]);
    const resolved = workflowSnapshots.get("run-10")!;
    workflowSnapshots.set(resolved.id, { ...resolved, status: "succeeded", waiting: undefined, finishedAt: Date.now() });
    expect((await read(await approver())).items.map(item => item.id)).not.toContain(resolved.id);
  } finally { db.close(); }
}, 30_000);
