import type { OrganizationAgentSpace, OrganizationAgentSpaceDetail } from "@orbit/runtime-contracts";
import { expect, it } from "vitest";
import { fixture, login } from "../helpers/saas-identity-fixture.js";

const root = "/organization-agent-spaces";
const roles = { "org-a": ["admin"], "org-b": ["viewer"] };

it("keeps the organization space API disabled unless the deployment enables it", async () => {
  const { baseURL, issuer, state } = await fixture();
  state.organizationRoles = roles;
  const { jar } = await login(baseURL, issuer);
  expect((await fetch(baseURL + "/api" + root, { headers: { Cookie: jar.header() } })).status).toBe(403);
});

it("uses signed organization membership, isolates sources and applies space member changes to existing sessions", async () => {
  const { baseURL, issuer, state, executions } = await fixture("restricted", false, "restricted");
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
  const admin = await as("admin", roles);
  const coAdmin = await as("co-admin", { "org-a": ["admin"] });
  const member = await as("member", { "org-a": ["viewer"], "org-b": ["viewer"] });
  const noRole = await as("no-role", {});
  state.organization = { beta: { id: "org-b" } };
  const otherOrg = await as("beta-admin", { "org-b": ["admin"] });
  expect((await fetch(baseURL + "/api" + root)).status).toBe(401);
  expect((await noRole(root)).status).toBe(403);
  expect((await member(root, "POST", { name: "普通成员创建" })).status).toBe(403);
  expect((await admin(root, "POST", { name: "伪造归属", organizationId: "org-b" })).status).toBe(400);
  const first = await data<OrganizationAgentSpace>(await admin(root, "POST", { name: "Alpha 销售" }), 201);
  const second = await data<OrganizationAgentSpace>(await otherOrg(root, "POST", { name: "Beta 销售" }), 201);
  expect(first).toMatchObject({ organizationId: "org-a", createdBy: "admin", role: "owner" });
  expect(second).toMatchObject({ organizationId: "org-b", createdBy: "beta-admin", role: "owner" });
  const target = `${root}/${first.id}`;
  const updateMember = (subject: string, role: string | null) => coAdmin(`${target}/members`, "POST", { subject, role });
  expect(await data<OrganizationAgentSpace[]>(await coAdmin(root))).toEqual([first]);
  expect(await data<OrganizationAgentSpace[]>(await otherOrg(root))).toEqual([second]);
  expect((await otherOrg(target)).status).toBe(404);
  expect((await otherOrg(`${target}/members`, "POST", { subject: "beta-admin", role: "viewer" })).status).toBe(404);
  expect((await updateMember("beta-admin", "viewer")).status).toBe(404);
  expect((await updateMember("no-role", "viewer")).status).toBe(404);
  expect((await updateMember("member", "owner")).status).toBe(400);
  expect((await member(target)).status).toBe(404);
  expect(await data<OrganizationAgentSpace[]>(await member(root))).toEqual([]);
  for (const role of ["viewer", "editor", "runner"]) {
    expect(await data(await updateMember("member", role))).toEqual({ subject: "member", role });
    expect(await data<OrganizationAgentSpace[]>(await member(root))).toEqual([{ ...first, role }]);
    expect(await data<OrganizationAgentSpaceDetail>(await member(target))).toEqual({ ...first, role, members: [] });
    expect((await member(`${target}/members`, "POST", { subject: "member", role: null })).status).toBe(403);
  }
  expect((await member("/auth/tenant", "POST", { tenantId: "org-b" })).status).toBe(200);
  expect((await member(target)).status).toBe(404);
  expect(await data<OrganizationAgentSpace[]>(await member(root))).toEqual([]);
  expect((await member("/auth/tenant", "POST", { tenantId: "org-a" })).status).toBe(200);
  expect((await member(target)).status).toBe(200);
  expect((await member(`${target}/runs`, "POST", {})).status).toBe(403);
  expect((await admin(`${target}/workbench`)).status).toBe(403);
  expect((await admin(`${target}/workflows`)).status).toBe(403);
  expect((await admin(`${target}/available-workflow-versions`)).status).toBe(403);
  expect((await admin("/organization-workbench/sessions")).status).toBe(403);
  expect((await updateMember("member", null)).status).toBe(200);
  expect((await member(target)).status).toBe(404);
  expect(await data<OrganizationAgentSpace[]>(await member(root))).toEqual([]);
  expect((await member("/auth/logout", "POST", {})).status).toBe(200);
  expect((await updateMember("member", "viewer")).status).toBe(404);
  expect(executions).toEqual([]);

  expect((await admin("/auth/tenant", "POST", { scope: "personal" })).status).toBe(200);
  expect((await admin(target)).status).toBe(403);
  expect((await admin(`/agent-spaces/${first.id}`)).status).toBe(404);
  const personal = await data<{ id: string }>(await admin("/agent-spaces", "POST", { name: "个人销售" }));
  expect((await admin("/auth/tenant", "POST", { tenantId: "org-a" })).status).toBe(200);
  expect((await admin(`${root}/${personal.id}`)).status).toBe(404);
});
