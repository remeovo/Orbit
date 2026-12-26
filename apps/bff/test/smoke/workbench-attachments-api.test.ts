import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createBffHttpServer } from "../../src/server.js";
import { createTestDraft } from "../unit/workflows/test-fixtures.js";

it("附件 HTTP 暂存与导入分离，越会话和无效包拒绝；重启保留合法附件元信息", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-attachment-http-"));
  const start = async () => {
    const server = await createBffHttpServer({ agentBaseUrl: "http://127.0.0.1:9999", fetchImpl: async () => Response.json({ connections: [], configuredModels: ["qa"], defaultModel: "qa" }), filePath: join(root, "business.json"), workflowDataRoot: join(root, "workflows"), skillDataRoot: join(root, "skills"), skillsRoot: join(root, "builtin"), remoteRegistryUrl: join(root, "registry.json"), registryServiceUrl: "" });
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r)); const a = server.address(); if (!a || typeof a === "string") throw new Error("port");
    return { server, api: async (path: string, body?: unknown, method = "POST") => { const response = await fetch(`http://127.0.0.1:${a.port}${path}`, { method: body === undefined ? "GET" : method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: response.status, ...await response.json() }; } };
  };
  let qa = await start();
  async function close() { qa.server.closeAllConnections(); await new Promise<void>(r => qa.server.close(() => r())); }
  try {
    const a = (await qa.api("/api/workbench/sessions", { modelId: "qa" })).data, b = (await qa.api("/api/workbench/sessions", { modelId: "qa" })).data;
    const content = { files: [{ path: "SKILL.md", content: "---\nname: attachment-api\ndescription: JSON附件验证\n---\nPRIVATE_BODY_NOT_FOR_MODEL" }, { path: "skill.json", content: JSON.stringify({ id: "attachment-api", name: "附件", version: "1.0.0", permissions: [] }) }] };
    const path = `/api/workbench/sessions/${a.id}/attachments`;
    const uploaded = await qa.api(path, { name: "skill.json", package: content }); expect(uploaded.status).toBe(200);
    expect(JSON.stringify(uploaded)).not.toContain("PRIVATE_BODY_NOT_FOR_MODEL");
    expect((await qa.api(`/api/workbench/sessions/${b.id}/attachments/${uploaded.data.id}`, {}, "DELETE")).status).toBe(404);
    expect((await qa.api(path, { name: "bad.json", package: { files: [{ path: "../../bad", content: "x" }] } })).status).toBe(400);
    expect((await qa.api("/api/skills")).skills).toHaveLength(0);
    const draft = createTestDraft();
    const workflow = await qa.api(path, { name: "workflow.json", kind: "workflow", package: draft });
    expect(workflow).toMatchObject({ status: 200, data: { kind: "workflow", workflowName: draft.name } });
    const preview = `${workflow.data.id}/workflow-preview`;
    expect((await qa.api(`/api/workbench/sessions/${b.id}/attachments/${preview}`)).status).toBe(404);
    expect((await qa.api("/api/workflows")).data).toEqual([]);
    await close(); qa = await start();
    expect((await qa.api(path)).data).toEqual([uploaded.data, workflow.data]);
    expect(await qa.api(`${path}/${preview}`)).toMatchObject({ status: 200, data: { publishable: true, edges: [{ id: "edge" }] } });
    expect((await qa.api(path + `/${uploaded.data.id}`, {}, "DELETE")).status).toBe(200);
    expect((await qa.api(path + `/${workflow.data.id}`, {}, "DELETE")).status).toBe(200);
    expect((await qa.api(path)).data).toEqual([]);
  } finally { await close(); await rm(root, { recursive: true, force: true }); }
}, 15000);
