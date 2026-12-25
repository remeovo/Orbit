import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { test } from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const entry = fileURLToPath(new URL("../src/main.js", import.meta.url));

test("help and invalid input work without a configured server", async () => {
  const env = { ...process.env, ORBIT_URL: "invalid" };
  const { stdout: help } = await exec(process.execPath, [entry, "workflow", "--help"], { env });
  assert.match(help, /orbit workflow run <workflow-id>/);
  assert.doesNotMatch(help, /orbit sop/);
  await assert.rejects(exec(process.execPath, [entry, "sop", "--help"], { env }), { code: 2, stderr: /未知命令/ });
  await assert.rejects(exec(process.execPath, [entry, "workflow", "run", "example", "--draft", "--version", "v1"], { env }), {
    code: 2,
    stdout: "",
    stderr: /--draft.*--version/,
  });
  await assert.rejects(exec(process.execPath, [entry, "session", "show", ".."], { env }), {
    code: 2,
    stdout: "",
    stderr: /ID/,
  });
});

test("publishes against the requested revision and surfaces BFF errors separately from JSON output", async (t) => {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/api/workflows/workflow%3Anightly/publish");
    assert.deepEqual(JSON.parse(Buffer.concat(chunks)), { expectedRevision: 3 });
    res.writeHead(409, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: { code: "WORKFLOW_REVISION_CONFLICT", message: "草稿已更新" } }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  await assert.rejects(exec(process.execPath, [entry, "workflow", "publish", "workflow:nightly", "--revision", "3", "--url", url]), {
    code: 1,
    stdout: "",
    stderr: /HTTP 409.*WORKFLOW_REVISION_CONFLICT.*草稿已更新/,
  });
});

test("evaluation gate keeps the JSON report when a regression blocks delivery", async (t) => {
  const body = { ok: true, data: { id: "eval-1", gate: "blocked", completed: 3, total: 3 } };
  const server = createServer((req, res) => {
    assert.equal(req.url, "/api/evaluations/eval-1/gate");
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  await assert.rejects(exec(process.execPath, [entry, "eval", "gate", "eval-1", "--url", `http://127.0.0.1:${server.address().port}`]), error => {
    assert.equal(error.code, 3);
    assert.deepEqual(JSON.parse(error.stdout), body);
    return true;
  });
});
