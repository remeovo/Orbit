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
  const body = { ok: true, data: { id: "eval-1", gate: "blocked", completed: 3, total: 3, gateDecision: {
    gate: "blocked", policy: { version: 1, minCandidatePassPercent: 80 },
    violations: [{ rule: "candidate_pass_rate", minimumPercent: 80, bestPossiblePercent: 200 / 3, scored: 3, total: 3 }],
  } } };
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

test("waits for a sampled gate and writes the portable evidence object to stdout", async (t) => {
  let requests = 0;
  const artifact = { schemaVersion: 1, report: { id: "sampled", samplesPerCase: 3 }, versions: [], runs: [] };
  const server = createServer((req, res) => {
    const data = req.url === "/api/evaluations/sampled/evidence" ? artifact : {
      gate: ++requests === 1 ? "pending" : "passed", samplesPerCase: 3,
    };
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true, data }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  const gate = await exec(process.execPath, [entry, "eval", "gate", "sampled", "--wait", "5", "--url", url]);
  assert.equal(requests, 2);
  assert.equal(JSON.parse(gate.stdout).data.gate, "passed");
  const evidence = await exec(process.execPath, [entry, "eval", "export", "sampled", "--url", url]);
  assert.deepEqual(JSON.parse(evidence.stdout), artifact);
});

test("retests a saved evaluation with the requested candidate", async (t) => {
  const input = { name: "复测", candidate: "v3" };
  const saved = { ok: true, data: { id: "next", sourceEvaluationId: "previous", total: 4 } };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/api/evaluations/previous/retest");
    assert.deepEqual(JSON.parse(Buffer.concat(chunks)), input);
    res.writeHead(202, { "Content-Type": "application/json" }).end(JSON.stringify(saved));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const output = await new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [entry, "eval", "retest", "previous", "--file", "-", "--url", `http://127.0.0.1:${server.address().port}`],
      (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin.end(JSON.stringify(input));
  });
  assert.deepEqual(JSON.parse(output), saved);
});
