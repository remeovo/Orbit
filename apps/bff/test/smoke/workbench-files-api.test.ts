import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createBffHttpServer } from "../../src/server.js";
import { WORKBENCH_FILE_LIMITS, type WorkbenchRuntimeInput } from "@orbit/runtime-contracts";
import { WORKFLOW_PAYLOAD_LIMITS } from "@orbit/workflow-core";
import { WorkbenchFiles } from "../../src/workbench/workbench-files.service.js";
import { createWorkbenchFixture } from "../fixtures/workbench.js";

function onePagePdf() {
  let data = "%PDF-1.4\n";
  const content = "BT /F1 14 Tf 10 25 Td (Fixture document) Tj ET";
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R /MediaBox [0 0 300 100] >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", `<< /Length ${content.length} >>\nstream\n${content}\nendstream`];
  const offsets = objects.map((object, index) => {
    const offset = data.length;
    data += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, "0");
  });
  return data + `xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => `${offset} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${data.length}\n%%EOF\n`;
}

it("通用附件仅绑定到所属消息，发送后原件与模型分段读取跨重启可用", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-message-files-"));
  let base = "";
  const seen: Record<string, string> = {};
  const progress = { generation: { calls: 1, completedCalls: 1, knownUsageCalls: 0 }, summary: { calls: 0, completedCalls: 0, knownUsageCalls: 0 }, reservedTokens: 3000, contextWindowTokens: 16000 };
  const token = "service-token-for-test-0123456789abcdef";
  const start = async () => {
    const server = await createBffHttpServer({ agentBaseUrl: "http://127.0.0.1:9999", agentServiceToken: token,
      workflowDataRoot: root, filePath: join(root, "local.json"), skillDataRoot: join(root, "skills"), skillsRoot: join(root, "builtin"), registryServiceUrl: "",
      fetchImpl: async (url, options) => {
        if (new URL(String(url)).pathname === "/model-connections") return Response.json({ connections: [], configuredModels: ["qa"], defaultModel: "qa" });
        const request: WorkbenchRuntimeInput = JSON.parse(String(options?.body));
        const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}`, "X-Orbit-Workbench-Grant": request.grant };
        for (const file of request.files ?? []) {
          if (file.kind === "image") {
            const image = await fetch(`${base}/api/workbench/internal/images/${file.id}`, { headers });
            seen.image = image.headers.get("content-type") ?? "";
            await image.arrayBuffer();
          } else {
            const reply = await fetch(`${base}/api/workbench/internal/tools`, { method: "POST", headers, body: JSON.stringify({ operationId: `read-${file.id}`, tool: "read_message_file", arguments: { fileId: file.id, part: file.textChunks } }) });
            const body = await reply.json();
            seen[file.name] = body.data?.result?.text;
          }
        }
        const snapshot = { sessionRevision: request.sessionRevision, memoryRevision: 0, includedMessageIds: [], estimatedInputTokens: 1000, inputBudgetTokens: 12000, contextWindowTokens: 16000, outputReserveTokens: 2000, toolReserveTokens: 2000, estimator: "tokenx-1.3-margin-20pct", summaryCalls: 0 };
        return new Response([{ type: "progress", progress }, { type: "result", contextSnapshot: snapshot, progress, text: "附件已收到" }].map(event => JSON.stringify(event) + "\n").join(""));
      },
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("test server did not start");
    base = `http://127.0.0.1:${address.port}`;
    return server;
  };
  let server = await start();
  const close = () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });
  const post = (path: string, body: unknown) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  try {
    const rootPath = "/api/workbench/sessions";
    const a = (await (await post(rootPath, { modelId: "qa" })).json()).data;
    const b = (await (await post(rootPath, { modelId: "qa" })).json()).data;
    const path = `${rootPath}/${a.id}`;
    async function upload(name: string, body: BodyInit) {
      const reply = await fetch(`${base}${path}/files?${new URLSearchParams({ name })}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body });
      expect(reply.status).toBe(201);
      return (await reply.json()).data;
    }
    const text = "正文".repeat(2100) + "正文结尾";
    const document = await upload("粘贴文本.txt", text);
    expect(await upload("粘贴文本.txt", text)).toEqual(document);
    const pdf = await upload("report.pdf", onePagePdf());
    const png = await upload("image.png", Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQ4sAAAAASUVORK5CYII=", "base64")));
    expect([document.kind, pdf.kind, png.kind]).toEqual(["text", "file", "image"]);
    expect((await fetch(`${base}${path}/files/${document.id}`)).status).toBe(404);
    const input = { turnId: "send", revision: a.revision, message: "读一下附件", fileIds: [document.id, pdf.id, png.id] };
    expect((await post(`${rootPath}/${b.id}/messages`, { ...input, revision: b.revision })).status).toBe(404);
    expect((await post(`${path}/messages`, { ...input, spaceRun: { versionId: "space-version", inputIds: ["csv"] } })).status).toBe(400);
    expect((await post(`${path}/messages`, input)).status).toBe(202);
    await expect.poll(async () => (await (await fetch(`${base}${path}/turns/send`)).json()).data.status).toBe("succeeded");
    expect(seen).toMatchObject({ "粘贴文本.txt": expect.stringContaining("正文结尾"), "report.pdf": expect.stringContaining("Fixture document"), image: "image/png" });
    expect((await (await post(`${path}/messages`, input)).json()).data.replayed).toBe(true);
    expect((await fetch(`${base}${rootPath}/${b.id}/files/${document.id}`)).status).toBe(404);
    expect((await fetch(`${base}/api/workbench/internal/images/${png.id}`)).status).toBe(403);
    await close();
    server = await start();
    const original = await fetch(`${base}${path}/files/${document.id}`);
    expect(original.headers.get("content-disposition")).toMatch(/^attachment/);
    expect(await original.text()).toBe(text);
    expect((await (await fetch(`${base}${path}/history`)).json()).data.items[0].files).toEqual([document, pdf, png]);
  } finally {
    await close();
    await rm(root, { recursive: true, force: true });
  }
}, 15000);


it("试跑直传完整附件正文，拒绝未发送、无正文及超出运行容量的附件", async () => {
  const qa = await createWorkbenchFixture();
  try {
    const files = new WorkbenchFiles(qa.db, qa.repository);
    const session = qa.state.create({ modelId: "qa" });
    const text = "a".repeat(WORKBENCH_FILE_LIMITS.chunkChars - 1) + "🚢\r\n最后一行\n";
    const doc = await files.upload(session.id, "test.md", Buffer.from(text));
    const checklist = await files.upload(session.id, "checklist.md", Buffer.from("- 验收点\n"));
    const binary = await files.upload(session.id, "archive.bin", Buffer.from([0, 123]));
    const oversized = await files.upload(session.id, "oversized.txt", Buffer.from("货".repeat(WORKFLOW_PAYLOAD_LIMITS.inputBytes / 2)));
    const resolve = (id: string) => files.runInputs(session.id, [{ fileId: id, inputKey: "text" }], { urgent: false });
    expect(() => resolve(doc.id)).toThrow("该会话没有已发送的附件");
    qa.state.begin(session.id, { turnId: "send", revision: session.revision, message: "附件作为试跑输入", fileIds: [doc.id, checklist.id, binary.id, oversized.id] });
    expect(doc.textChunks).toBe(2);
    expect(resolve(doc.id)).toEqual({ text, urgent: false });
    expect(files.runInputs(session.id, [{ fileId: doc.id, inputKey: "text" }, { fileId: checklist.id, inputKey: "draft" }])).toEqual({ text, draft: "- 验收点\n" });
    expect(() => resolve(binary.id)).toThrow("没有可用于试跑的文本正文");
    expect(() => resolve(oversized.id)).toThrow();
  } finally { await qa.close(); }
});
