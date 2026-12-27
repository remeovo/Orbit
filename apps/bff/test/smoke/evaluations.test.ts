import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, request as forward, type Server } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluationGate, type EvaluationReport } from "@orbit/runtime-contracts";
import { chromium } from "playwright";
import { createStaticWebFixture } from "../helpers/static-web-fixture.mjs";
import { expect, it } from "vitest";
import { createBffHttpServer } from "../../src/server.js";
import { createTestDraft } from "../unit/workflows/test-fixtures.js";

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind");
  return `http://127.0.0.1:${address.port}`;
}

it("runs Agent acceptance and published version comparisons through Mastra and resumes the same run after a BFF restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-evaluation-"));
  const model = "evaluation-provider";
  const calls: string[] = [];
  const hold = Promise.withResolvers<void>();
  const cancellationHold = Promise.withResolvers<void>();
  let pauseModel = false;
  const fixtureResponses: string[] = [];
  const offeredToolNames: string[][] = [];
  const modelServer = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString("utf8");
    if (req.url !== "/v1/chat/completions") { res.writeHead(404).end(); return; }
    const skill = raw.includes("EVAL_KEEP_UNKNOWN") ? "v1" : raw.includes("EVAL_GUESS_OWNER") ? "v2" : "none";
    calls.push(skill);
    if (calls.length === 1) await hold.promise;
    if (pauseModel) await cancellationHold.promise;
    if (res.destroyed) return;
    if (raw.includes("EVAL_PROVIDER_REJECTS")) {
      res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { message: "Fixture rejected request" } }));
      return;
    }
    let content = raw.includes("EVAL_INVALID_OUTPUT") || (skill === "v2" && raw.includes("EVAL_CANDIDATE_INVALID")) ? "{}" : JSON.stringify({ owner: skill === "v1" || raw.includes("EVAL_FIXED_OWNER") ? null : "李明", evidence: "整理台账" });
    const body = JSON.parse(raw);
    const messages: { role: string; content?: string }[] = body.messages ?? [];
    const lastUser = messages.filter(message => message.role === "user").at(-1)?.content ?? "";
    const dialogue = lastUser.includes("EVAL_DIALOGUE");
    const first = lastUser.includes("EVAL_DIALOGUE_START");
    const correct = lastUser.includes("EVAL_DIALOGUE_CORRECT");
    const wrong = raw.includes("EVAL_WRONG_PATH");
    const toolResult = messages.find(message => message.role === "tool");
    const testingTools = dialogue ? first || (!correct && wrong) : raw.includes("EVAL_TOOL_ARGUMENTS");
    if (dialogue) {
      const replies = messages.filter(message => message.role === "assistant" && message.content);
      // Turn three has no owner in its input. The provider must receive actual assistant history.
      const prior = (correct || wrong ? replies[0] : replies.at(-1))?.content;
      const previousOwner = prior ? JSON.parse(prior).owner : "缺少上轮回答";
      content = lastUser.includes("EVAL_DIALOGUE_INVALID") ? "{}" : JSON.stringify({
        owner: first ? "海港" : correct && previousOwner === "海港" ? "河湾" : previousOwner, evidence: first ? "已读取档案" : "会话回复",
      });
    } else {
      if (testingTools && toolResult) fixtureResponses.push(JSON.stringify(toolResult.content));
      if (testingTools && !toolResult) offeredToolNames.push((body.tools ?? []).map((tool: { function: { name: string } }) => tool.function.name));
    }
    const args = { path: dialogue ? "plan.json" : wrong ? "wrong-record.txt" : "fixture-record.txt" };
    const choices = testingTools && !toolResult
      ? [{ delta: { role: "assistant", tool_calls: [{ index: 0, id: "eval-call", type: "function", function: { name: "read_file", arguments: JSON.stringify(args) } }] }, finish_reason: null },
        { delta: {}, finish_reason: "tool_calls" }]
      : [{ delta: { role: "assistant", content }, finish_reason: null }, { delta: {}, finish_reason: "stop" }];
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const choice of choices) {
      res.write(`data: ${JSON.stringify({ id: "eval", object: "chat.completion.chunk", created: 1, model, choices: [{ index: 0, ...choice }] })}\n\n`);
    }
    res.end("data: [DONE]\n\n");
  });
  const provider = await listen(modelServer);
  const entry = new URL("../../../agent-cli/src/entrypoints/server.ts", import.meta.url).href;
  const child = spawn(process.execPath, ["--import", createRequire(import.meta.url).resolve("tsx"), "--input-type=module", "--eval", `
    import { runServer } from ${JSON.stringify(entry)};
    const server = await runServer({ mode: "local", port: 0 });
    console.log("EVAL_READY:" + server.address().port);
  `], { cwd: root, env: { ...process.env, NODE_ENV: "test", AGENT_MODE: "local", AGENT_SERVICE_TOKEN: undefined, AGENT_PRIVACY_PERSISTENCE_MODE: "default",
    AGENT_SKILLHUB_ROOTS: join(root, "skills"), SKILLHUB_DATA_ROOT: join(root, "skills"),
    TSX_TSCONFIG_PATH: fileURLToPath(new URL("../../../agent-cli/tsconfig.json", import.meta.url)),
    MODEL_ID: model, MODEL_PROVIDER: "", MODEL_CONFIG_FILE: "", MODEL_CODING: "", OPENAI_BASE_URL: `${provider}/v1`, OPENAI_API_KEY: "fixture-key" },
  stdio: ["ignore", "pipe", "pipe"] });
  let bff: Server | undefined;
  let down: Promise<void> | undefined;
  async function closeBff() {
    bff?.close();
    bff?.closeAllConnections();
    await down;
    bff = undefined;
  }
  try {
    const agent = await new Promise<string>((resolve, reject) => {
      let diagnostics = "";
      const timer = setTimeout(() => reject(new Error(`Runtime startup timeout: ${diagnostics}`)), 25_000);
      child.stderr!.on("data", data => { diagnostics += data; });
      child.stdout!.on("data", data => {
        diagnostics += data;
        const ready = /EVAL_READY:(\d+)/.exec(diagnostics);
        if (ready) { clearTimeout(timer); resolve(`http://127.0.0.1:${ready[1]}`); }
      });
      child.once("error", error => { clearTimeout(timer); reject(error); });
      child.once("exit", () => { clearTimeout(timer); reject(new Error(diagnostics)); });
    });
    let url = "";
    async function startBff() {
      const closed = Promise.withResolvers<void>();
      bff = await createBffHttpServer({ agentBaseUrl: agent, identity: { mode: "local" }, filePath: join(root, "state.json"), workflowDataRoot: join(root, "workflows"),
        skillDataRoot: join(root, "skills"), registryServiceUrl: "", remoteRegistryUrl: join(root, "registry.json"),
        onShutdown: error => error ? closed.reject(error) : closed.resolve() });
      down = closed.promise;
      url = await listen(bff);
    }
    await startBff();
    async function request(path: string, method = "GET", body?: unknown, status?: number) {
      const response = await fetch(`${url}/api/${path}`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const payload = await response.json();
      if (status) expect(response.status, JSON.stringify(payload)).toBe(status);
      else expect(response.ok, JSON.stringify(payload)).toBe(true);
      return payload;
    }
    async function skill(version: string, instruction: string) {
      const name = "evaluation-meeting";
      await request("skills/local-packages", "POST", { skillPackageVersion: "1.0", files: [
        { path: "SKILL.md", content: `---\nname: ${name}\ndescription: 会议行动项归属\n---\n${instruction}` },
        { path: "skill.json", content: JSON.stringify({ id: name, name, description: "会议行动项归属", version, runtime: "prompt", permissions: [], entry: "SKILL.md" }) },
      ] });
      await request(`skills/${name}/install`, "POST", { version, sourceType: "custom" });
      return { skillId: name, version, sourceType: "custom", registrySource: "local" };
    }
    const first = await skill("1.0.0", "EVAL_KEEP_UNKNOWN 负责人未指定时保留 null。");
    const config = { name: "行动项助理", systemPrompt: "提取行动项和引用。", skills: [first], configuration: { modelId: model,
      outputSchema: { type: "object", properties: { owner: { type: ["string", "null"] }, evidence: { type: "string" } }, required: ["owner", "evidence"] } } };
    const { agent: profile } = await request("agents", "POST", config);
    const { version: baseline } = await request(`agents/${profile.id}/versions`, "POST", {});
    const { agent: acceptanceProfile } = await request("agents", "POST", { ...config, name: "单版验收助理" });
    const { version: acceptanceVersion } = await request(`agents/${acceptanceProfile.id}/versions`, "POST", {});
    const second = await skill("2.0.0", "EVAL_GUESS_OWNER 负责人未指定时补猜一个姓名。");
    const { agent: updated } = await request(`agents/${profile.id}`, "PUT", { ...config, revision: profile.revision, skills: [second] });
    const { version: candidate } = await request(`agents/${profile.id}/versions`, "POST", {});
    const dataset = { name: "固定纪要", cases: [{ name: "缺失负责人", inputs: { notes: "请整理台账" }, assertions: [
      { kind: "equals", path: ["owner"], expected: null }, { kind: "quote", path: ["evidence"], input: "notes" },
    ] }] };
    const target = { kind: "skill", id: profile.id, skillId: first.skillId, baseline: baseline.id, candidate: candidate.id };
    const { data: queued } = await request("evaluations", "POST", { name: "Skill 版本对照", dataset, target }, 202);
    await expect.poll(() => calls.length, { timeout: 8_000 }).toBe(1);
    await request("evaluations", "POST", { name: "并发提交", dataset, target }, 409);
    await closeBff();
    await startBff();
    hold.resolve();
    async function finish(id: string, total: number): Promise<EvaluationReport> {
      await expect.poll(async () => (await request(`evaluations/${id}`)).data.completed, { timeout: 12_000 }).toBe(total);
      return (await request(`evaluations/${id}`)).data;
    }
    const skillReport = await finish(queued.id, 3);
    expect(skillReport.results.map(row => row.runId)).toEqual(queued.results.map((row: { runId: string }) => row.runId));
    expect(skillReport.results.map(row => row.status), JSON.stringify(skillReport.results)).toEqual(["failed", "passed", "failed"]);
    expect(calls).toEqual(["none", "v1", "v2"]);
    expect(evaluationGate(skillReport)).toBe("blocked");
    const { data: skillEvidence } = await request(`evaluations/${skillReport.id}/evidence`);
    expect(skillEvidence).toMatchObject({ schemaVersion: 1, gate: "blocked", report: { dataset, samplesPerCase: 1 } });
    expect(skillEvidence.versions).toMatchObject([
      { arm: "control", status: "available", snapshot: { skillPolicy: { bindings: [] } } },
      { arm: "baseline", status: "available", snapshot: { id: baseline.id } },
      { arm: "candidate", status: "available", snapshot: { id: candidate.id } },
    ]);
    expect(skillEvidence.runs).toMatchObject([
      { status: "available", output: { owner: "李明" } }, { status: "available", output: { owner: null } },
      { status: "available", output: { owner: "李明" } },
    ]);
    const { data: agentBatch } = await request("evaluations", "POST", { name: "Agent 版本对照", dataset, target: { ...target, kind: "agent" } }, 202);
    const agentReport = await finish(agentBatch.id, 2);
    expect(agentReport.datasetHash).toBe(skillReport.datasetHash);
    expect(evaluationGate(agentReport)).toBe("blocked");
    await request(`evaluations/${agentReport.id}/retest`, "POST", { name: "无效复测", candidate: baseline.id }, 400);
    await request(`evaluations/${agentReport.id}/retest`, "POST", { name: "跨 Agent 复测", candidate: acceptanceVersion.id }, 422);
    const { data: regression } = await request("evaluations/regression-sets", "POST", {
      name: "会议纪要回归集", source: { evaluationId: agentReport.id, runId: agentReport.results[1]!.runId },
    }, 201);
    expect(regression.entries).toMatchObject([{ item: dataset.cases[0], source: { versionId: candidate.id, sampleIndex: 0 } }]);
    await request(`evaluations/regression-sets/${regression.id}/cases`, "POST", {
      evaluationId: agentReport.id, runId: agentReport.results[1]!.runId,
    }, 409);
    await request(`evaluations/regression-sets/${regression.id}/cases`, "POST", {
      evaluationId: agentReport.id, runId: agentReport.results[0]!.runId,
    }, 422);
    const { data: publishedSet } = await request(`evaluations/regression-sets/${regression.id}/versions`, "POST", { revision: regression.revision }, 201);
    await request(`evaluations/regression-sets/${regression.id}/cases/${regression.entries[0].id}`, "PUT", {
      revision: regression.revision, item: { ...dataset.cases[0], name: "未知负责人" },
    });
    await request(`evaluations/regression-sets/${regression.id}/versions`, "POST", { revision: regression.revision }, 409);
    const policy = { minCandidatePassPercent: 80, maxCaseDropPoints: 100 };
    const comparison = { name: "固定回归集门禁", target: agentReport.target, regressionVersionId: publishedSet.id };
    await request("evaluations", "POST", { ...comparison, gatePolicy: { minCandidatePassPercent: 101 } }, 400);
    const { data: gated } = await request("evaluations", "POST", { ...comparison, gatePolicy: policy }, 202);
    await finish(gated.id, 2);
    await closeBff();
    await startBff();
    const { data: frozen } = await request(`evaluations/regression-sets/versions/${publishedSet.id}`);
    expect(frozen.entries[0].item).toEqual(dataset.cases[0]);
    await request("evaluations", "POST", { name: "混用数据集", target: agentReport.target, regressionVersionId: publishedSet.id, dataset }, 400);
    const { data: savedGate } = await request(`evaluations/${gated.id}/gate`);
    expect(savedGate).toMatchObject({ gate: "blocked", gateDecision: { policy: { ...policy, version: 1 }, violations: [
      { rule: "candidate_pass_rate", minimumPercent: 80, bestPossiblePercent: 0, scored: 1, total: 1 },
    ] } });
    const { data: gatedEvidence } = await request(`evaluations/${gated.id}/evidence`);
    expect(gatedEvidence.gateDecision).toEqual(savedGate.gateDecision);
    await request(`evaluations/${gated.id}/retest`, "POST", { name: "改变门禁", gatePolicy: {} }, 400);
    const { data: repeatedGate } = await request(`evaluations/${gated.id}/retest`, "POST", { name: "沿用门禁复测" }, 202);
    expect(await finish(repeatedGate.id, 2)).toMatchObject({ gatePolicy: { ...policy, version: 1 }, regressionVersion: { id: publishedSet.id } });
    const workflow = createTestDraft("agent-test-evaluation-workflow");
    await request("workflows", "POST", { draft: workflow });
    const publish = (expectedRevision: number) => request(`workflows/${workflow.id}/publish`, "POST", { expectedRevision });
    const { data: workflowBaseline } = await publish(0);
    await request(`workflows/${workflow.id}`, "PUT", { draft: { ...workflow, name: "改名后的工作流" }, expectedRevision: 0 });
    const { data: workflowCandidate } = await publish(1);
    const { data: workflowBatch } = await request("evaluations", "POST", { name: "Workflow 版本对照",
      dataset: { name: "固定输出", cases: [{ name: "输出", inputs: {}, assertions: [{ kind: "equals", path: ["in"], expected: {} }] }] },
      target: { kind: "workflow", id: workflow.id, baseline: workflowBaseline.id, candidate: workflowCandidate.id } }, 202);
    const workflowReport = await finish(workflowBatch.id, 2);
    expect(workflowReport.results.map(row => row.status), JSON.stringify(workflowReport.results)).toEqual(["passed", "passed"]);
    const { data: run } = await request(`workflow-runs/${workflowReport.results[1]!.runId}`);
    expect(run.versionId).toBe(workflowCandidate.id);
    expect((await request(`evaluations/${skillReport.id}/gate`)).data.gate).toBe("blocked");

    const beforeCancel = calls.length;
    pauseModel = true;
    const { data: cancelledBatch } = await request("evaluations", "POST", { name: "待取消试跑", dataset, target: { ...target, kind: "agent" } }, 202);
    await expect.poll(() => calls.length, { timeout: 8_000 }).toBe(beforeCancel + 1);
    await request(`evaluations/${cancelledBatch.id}/cancel`, "POST", undefined, 202);
    const cancelled = await finish(cancelledBatch.id, 2);
    expect(cancelled.results.map(row => row.status), JSON.stringify(cancelled.results)).toEqual(["cancelled", "cancelled"]);
    expect(calls).toHaveLength(beforeCancel + 1);
    expect(evaluationGate(cancelled)).toBe("inconclusive");
    pauseModel = false;
    cancellationHold.resolve();

    const acceptanceTarget = { kind: "agent", mode: "single", id: acceptanceProfile.id, candidate: acceptanceVersion.id };
    const beforeAcceptance = calls.length;
    await request("evaluations", "POST", { name: "版本不属于该 Agent", dataset, target: { ...acceptanceTarget, candidate: baseline.id } }, 422);
    expect(calls).toHaveLength(beforeAcceptance);
    const { data: acceptance } = await request("evaluations", "POST", { name: "单版验收", dataset, target: acceptanceTarget }, 202);
    const acceptanceReport = await finish(acceptance.id, 1);
    expect(acceptanceReport.arms).toMatchObject([{ key: "candidate", versionId: acceptanceVersion.id, modelId: model, outputMode: "prompt" }]);
    expect(acceptanceReport.results.map(row => row.status)).toEqual(["passed"]);
    expect((await request(`evaluations/${acceptance.id}/gate`)).data.gate).toBe("passed");
    const { data: rejected } = await request("evaluations", "POST", { name: "单版验收失败", dataset, target: { ...acceptanceTarget, id: profile.id, candidate: candidate.id } }, 202);
    const rejectedReport = await finish(rejected.id, 1);
    expect(rejectedReport.results.map(row => row.status)).toEqual(["failed"]);
    expect((await request(`evaluations/${rejected.id}/gate`)).data.gate).toBe("blocked");
    expect(calls.slice(beforeAcceptance)).toEqual(["v1", "v2"]);

    const { data: interrupted } = await request("evaluations", "POST", {
      name: "单版验收执行异常", target: acceptanceTarget,
      dataset: { ...dataset, cases: [{ ...dataset.cases[0], inputs: { notes: "EVAL_PROVIDER_REJECTS" } }] },
    }, 202);
    const interruptedReport = await finish(interrupted.id, 1);
    expect(interruptedReport.results.map(row => row.status)).toEqual(["execution_error"]);
    expect((await request(`evaluations/${interrupted.id}/gate`)).data.gate).toBe("inconclusive");

    const { data: invalidOutput } = await request("evaluations", "POST", {
      name: "单版验收输出契约不符", target: acceptanceTarget,
      dataset: { ...dataset, cases: [{ ...dataset.cases[0], inputs: { notes: "EVAL_INVALID_OUTPUT" } }] },
    }, 202);
    const invalidOutputReport = await finish(invalidOutput.id, 1);
    expect(invalidOutputReport.results[0]).toMatchObject({ status: "failed", runStatus: "failed", error: "WORKFLOW_AGENT_OUTPUT_SCHEMA_INVALID" });

    const invalidPairDataset = { ...dataset, cases: [
      { ...dataset.cases[0], inputs: { notes: "请整理台账 EVAL_CANDIDATE_INVALID" } },
      { ...dataset.cases[0], name: "普通输出" },
    ] };
    const { data: invalidPair } = await request("evaluations", "POST", { name: "Agent 输出原文对照", dataset: invalidPairDataset, target: { ...target, kind: "agent" } }, 202);
    await finish(invalidPair.id, 4);

    const toolConfig = { ...config, name: "工具断言助理", systemPrompt: "EVAL_TOOL_ARGUMENTS EVAL_FIXED_OWNER", skills: [],
      configuration: { ...config.configuration, allowedToolIds: ["read_file"] } };
    const { agent: usingTools } = await request("agents", "POST", toolConfig);
    const { version: correctToolVersion } = await request(`agents/${usingTools.id}/versions`, "POST", {});
    await request(`agents/${usingTools.id}`, "PUT", { ...toolConfig, revision: usingTools.revision, systemPrompt: "EVAL_TOOL_ARGUMENTS EVAL_FIXED_OWNER EVAL_WRONG_PATH" });
    const { version: wrongToolVersion } = await request(`agents/${usingTools.id}/versions`, "POST", {});
    const toolTarget = { kind: "agent", id: usingTools.id, baseline: correctToolVersion.id, candidate: wrongToolVersion.id };
    await request("evaluations", "POST", { name: "不能调用未替换的本机工具", dataset, target: toolTarget }, 422);
    const toolDataset = { name: "工具调用", cases: ["fixture-answer-first", "fixture-answer-second"].map((value, index) => ({
      name: `查找记录 ${index + 1}`, inputs: { notes: "请整理台账" },
      assertions: [...dataset.cases[0].assertions, { kind: "tool_call", toolId: "read_file", count: 1, args: { path: "fixture-record.txt" } }],
      toolFixtures: [{ toolId: "read_file", description: "Read a record by path", output: { value } },
        { toolId: "notify_customer", description: "Notify customer", output: { ok: true } }],
    })) };
    const { data: toolBatch } = await request("evaluations", "POST", { name: "工具参数对照", target: toolTarget, dataset: toolDataset }, 202);
    const toolReport = await finish(toolBatch.id, 4);
    expect(toolReport.scorer).toBe("json-and-tool-assertions/v2");
    expect(toolReport.results.map(({ status, error, toolCalls, checks }) => ({ status, error, toolCalls, checks: checks?.at(-1) }))).toMatchObject([
      { status: "passed", toolCalls: [{ toolId: "read_file", args: { path: "fixture-record.txt" } }], checks: { passed: true, actual: 1 } },
      { status: "failed", toolCalls: [{ toolId: "read_file", args: { path: "wrong-record.txt" } }], checks: { passed: false, actual: 0 } },
      { status: "passed", toolCalls: [{ toolId: "read_file", args: { path: "fixture-record.txt" } }] },
      { status: "failed", toolCalls: [{ toolId: "read_file", args: { path: "wrong-record.txt" } }] },
    ]);
    expect(offeredToolNames).toEqual(Array.from({ length: 4 }, () => ["read_file"]));
    expect(fixtureResponses).toHaveLength(4);
    expect(fixtureResponses.map((response, index) => response.includes(index < 2 ? "fixture-answer-first" : "fixture-answer-second"))).toEqual([true, true, true, true]);
    const { data: toolEvidence } = await request(`evaluations/${toolBatch.id}/evidence`);
    expect(toolEvidence).toMatchObject({ gate: "blocked", report: { results: toolReport.results } });
    const { data: toolSet } = await request("evaluations/regression-sets", "POST", {
      name: "工具参数回归集", source: { evaluationId: toolBatch.id, runId: toolReport.results[1]!.runId },
    }, 201);
    expect(toolSet.entries[0].item).toEqual(toolDataset.cases[0]);
    const { data: frozenTools } = await request(`evaluations/regression-sets/${toolSet.id}/versions`, "POST", { revision: toolSet.revision }, 201);
    const { data: toolAcceptance } = await request("evaluations", "POST", { name: "验收工具回归集", regressionVersionId: frozenTools.id,
      target: { kind: "agent", mode: "single", id: usingTools.id, candidate: correctToolVersion.id },
    }, 202);
    const replay = await finish(toolAcceptance.id, 1);
    expect(evaluationGate(replay)).toBe("passed");
    expect(replay.results[0]?.toolCalls).toEqual([{ toolId: "read_file", args: { path: "fixture-record.txt" } }]);

    async function evaluateDialogue() {
      const item = { name: "更正项目后沿用历史", inputs: { notes: "EVAL_DIALOGUE_START 项目海港，请先读取 plan.json。" },
        toolFixtures: [{ toolId: "read_file", description: "Read a plan by path", output: { project: "海港" } }],
        assertions: [{ kind: "tool_call", toolId: "read_file", count: 1, args: { path: "plan.json" } }],
        followUps: [
          { inputs: { notes: "EVAL_DIALOGUE_CORRECT 项目更正为河湾。" } },
          { inputs: { notes: "EVAL_DIALOGUE_RECALL 当前项目是什么？" }, assertions: [
            { kind: "equals", path: ["owner"], expected: "河湾" }, { kind: "tool_call", toolId: "read_file", count: 0 },
          ] },
        ] };
      const dialogueDataset = { name: "多轮对话", cases: [item, { ...item, name: "中间轮输出契约失败", followUps: [
        { inputs: { notes: "EVAL_DIALOGUE_INVALID EVAL_DIALOGUE_CORRECT" } }, item.followUps[1],
      ] }] };
      const { data: batch } = await request("evaluations", "POST", { name: "项目更正多轮对照", dataset: dialogueDataset, target: toolTarget }, 202);
      const completed = await finish(batch.id, 4);
      expect(completed.scorer).toBe("dialogue-assertions/v3");
      expect(evaluationGate(completed)).toBe("blocked");
      expect(completed.results).toMatchObject([
        { status: "passed", turns: [
          { output: { owner: "海港" }, toolCalls: [{ toolId: "read_file", args: { path: "plan.json" } }] },
          { output: { owner: "河湾" }, toolCalls: [], checks: [] },
          { output: { owner: "河湾" }, toolCalls: [], checks: [{ passed: true }, { passed: true, actual: 0 }] },
        ] },
        { status: "failed", turns: [
          { output: { owner: "海港" } }, { output: { owner: "河湾" } },
          { output: { owner: "海港" }, toolCalls: [{ toolId: "read_file" }], checks: [{ passed: false }, { passed: false, actual: 1 }] },
        ] },
        { status: "failed", failedTurn: 1, turns: [{ output: { owner: "海港" } }] },
        { status: "failed", failedTurn: 1, turns: [{ output: { owner: "海港" } }] },
      ]);
      expect(completed.results.map(row => row.turns?.length)).toEqual([3, 3, 1, 1]);
      const { data: exported } = await request(`evaluations/${batch.id}/evidence`);
      expect(exported.report.results).toEqual(completed.results);
      const { data: captured } = await request("evaluations/regression-sets", "POST", { name: "多轮回归集",
        source: { evaluationId: batch.id, runId: completed.results[1]!.runId } }, 201);
      expect(captured.entries[0].item.followUps).toEqual(completed.dataset.cases[0]?.followUps);
    }

    const executablePath = process.env.ORBIT_EVALUATION_BROWSER_EXECUTABLE;
    if (!executablePath) await evaluateDialogue();
    if (executablePath) {
      const staticServer = createStaticWebFixture();
      const web = await listen(staticServer);
      const gateway = createServer((req, res) => {
        const path = req.url ?? "/";
        const upstream = forward(new URL(path, path.startsWith("/api/") ? url : web), { method: req.method, headers: req.headers }, response => {
          res.writeHead(response.statusCode ?? 502, response.headers);
          response.pipe(res);
        });
        upstream.on("error", () => res.destroy());
        req.pipe(upstream);
      });
      const origin = await listen(gateway);
      try {
        const browser = await chromium.launch({ executablePath });
        try {
          const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, reducedMotion: "reduce" });
          page.setDefaultTimeout(8_000);
          await page.goto(`${origin}/studio`);
          await page.getByRole("button", { name: "评测", exact: true }).click();
          const history = page.getByRole("region", { name: "评测记录" });
          await history.getByRole("button", { name: "单版验收", exact: true }).waitFor();
          expect(await page.getByRole("region", { name: "评测报告" }).count()).toBe(0);

          await page.getByRole("button", { name: "Agent", exact: true }).click();
          await page.getByRole("button", { name: `打开 ${acceptanceProfile.name}`, exact: true }).click();
          await page.getByRole("dialog", { name: "Agent 详情" }).getByRole("button", { name: "版本评测", exact: true }).click();
          await page.getByLabel("实验名称", { exact: true }).fill("浏览器单版验收");
          await expect.poll(() => page.getByLabel("验收版本", { exact: true }).innerText()).toBe("v1");
          expect(await page.getByLabel("基线版本", { exact: true }).count()).toBe(0);
          const form = page.getByRole("form", { name: "新建评测" });
          await form.getByText(model, { exact: true }).waitFor();
          await form.getByText("提示词与结果校验", { exact: true }).waitFor();
          await page.getByRole("button", { name: "填入示例", exact: true }).click();
          await page.getByRole("textbox", { name: "数据集 JSON", exact: true }).fill("{");
          await page.getByText("请检查数据集 JSON 格式。", { exact: true }).waitFor();
          expect(await page.getByRole("button", { name: "运行评测", exact: true }).isDisabled()).toBe(true);
          await form.getByRole("textbox", { name: "数据集 JSON", exact: true }).fill(JSON.stringify({ ...dataset, cases: [] }));
          await form.getByText("每次评测需要 1 至 30 条用例。", { exact: true }).waitFor();
          await page.getByLabel("导入数据集", { exact: true }).setInputFiles({ name: "meeting.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(dataset)) });
          await page.getByText("1 条用例 · 计划运行 1 次", { exact: true }).waitFor();
          await page.getByRole("button", { name: "运行评测", exact: true }).click();
          const report = page.getByRole("region", { name: "评测报告" });
          await report.getByText("验收通过", { exact: true }).waitFor();
          await report.getByRole("columnheader", { name: "验收结果", exact: true }).waitFor();
          if (process.env.ORBIT_EVALUATION_SCREENSHOT) await page.screenshot({ path: process.env.ORBIT_EVALUATION_SCREENSHOT, animations: "disabled" });
          await report.getByRole("button", { name: "缺失负责人", exact: true }).click();
          const details = page.getByRole("dialog", { name: "用例详情" });
          await details.getByText("2 / 2 条断言通过", { exact: true }).waitFor();
          await details.getByRole("button", { name: "关闭用例详情", exact: true }).click();
          const back = page.getByRole("button", { name: "返回评测记录", exact: true });
          await back.click();
          await history.getByRole("button", { name: /单版验收失败/ }).click();
          await report.getByText("验收未通过", { exact: true }).waitFor();
          await report.getByText("断言失败", { exact: true }).waitFor();
          await back.click();
          await history.getByRole("button", { name: /单版验收执行异常/ }).click();
          await report.getByText("结果待确认", { exact: true }).waitFor();
          await report.getByText("执行异常", { exact: true }).waitFor();
          await back.click();
          await history.getByRole("button", { name: /单版验收输出契约不符/ }).click();
          await report.getByText("输出契约不符", { exact: true }).waitFor();
          await report.getByRole("button", { name: "缺失负责人", exact: true }).click();
          const inputButton = details.getByRole("button", { name: "用例输入", exact: true });
          const acceptanceHeading = details.getByRole("heading", { name: "验收版本", exact: true });
          await acceptanceHeading.waitFor();
          const inputBounds = (await inputButton.boundingBox())!;
          const headingBounds = (await acceptanceHeading.boundingBox())!;
          expect(headingBounds.y - inputBounds.y - inputBounds.height).toBeLessThan(55);
          await details.getByRole("button", { name: "查看运行", exact: true }).click();
          const invalidRun = page.getByRole("dialog", { name: "Workflow 运行详情" });
          await invalidRun.getByText(/缺少必填.*owner/).waitFor();
          await invalidRun.getByRole("button", { name: "关闭详情", exact: true }).click();
          await details.getByRole("button", { name: "关闭用例详情", exact: true }).click();
          await page.goto(`${origin}/studio`);
          await page.getByRole("button", { name: "Agent", exact: true }).click();
          await page.getByRole("button", { name: `打开 ${profile.name}`, exact: true }).click();
          await page.getByRole("dialog", { name: "Agent 详情" }).getByRole("button", { name: "版本评测", exact: true }).click();
          await page.getByLabel("实验名称", { exact: true }).fill("浏览器 Agent 对照");
          await expect.poll(() => form.getByRole("button", { name: "Agent", exact: true }).innerText()).toBe(profile.name);
          await page.getByLabel("评测模式", { exact: true }).click();
          await page.getByRole("option", { name: "版本对比", exact: true }).click();
          await page.getByLabel("基线版本", { exact: true }).click();
          await page.getByRole("option", { name: "v1", exact: true }).click();
          await page.getByLabel("候选版本", { exact: true }).click();
          await page.getByRole("option", { name: "v2", exact: true }).click();
          await page.getByLabel("每组每用例采样", { exact: true }).click();
          await page.getByRole("option", { name: "2 次", exact: true }).click();
          await page.getByLabel("导入数据集", { exact: true }).setInputFiles({ name: "meeting.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(dataset)) });
          await page.getByText("1 条用例 · 计划运行 4 次", { exact: true }).waitFor();
          await page.getByRole("button", { name: "运行评测", exact: true }).click();
          await report.getByText("检出回归", { exact: true }).waitFor();
          await page.reload();
          await page.getByRole("button", { name: "评测", exact: true }).click();
          await history.getByRole("button", { name: "浏览器 Agent 对照", exact: true }).click();
          const downloading = page.waitForEvent("download");
          await report.getByRole("button", { name: "导出证据", exact: true }).click();
          const download = await downloading;
          expect(download.suggestedFilename()).toMatch(/^orbit-evaluation-.*\.json$/);
          const evidence = JSON.parse(await readFile(await download.path(), "utf8"));
          expect(evidence.report.samplesPerCase).toBe(2);
          expect(evidence.report.results.map((result: { sampleIndex: number }) => result.sampleIndex)).toEqual([0, 0, 1, 1]);
          expect(new Set(evidence.runs.map((run: { runId: string }) => run.runId)).size).toBe(4);
          expect(evidence.runs.every((run: { status: string }) => run.status === "available")).toBe(true);
          expect(evidence.metrics).toMatchObject([{ arm: "baseline", passed: 2, duration: { samples: 2 } }, { arm: "candidate", passed: 0 }]);
          await report.getByRole("button", { name: "配置差异", exact: true }).click();
          const configuration = report.getByRole("region", { name: "配置差异" });
          await configuration.getByText('"version": "1.0.0"', { exact: true }).waitFor();
          await configuration.getByText('"version": "2.0.0"', { exact: true }).waitFor();
          await report.getByRole("button", { name: "发起复测", exact: true }).click();
          await expect.poll(() => page.getByLabel("基线版本", { exact: true }).innerText()).toBe("v1");
          expect(await page.getByLabel("基线版本", { exact: true }).isDisabled()).toBe(true);
          await page.getByText("1 条用例 · 计划运行 4 次", { exact: true }).waitFor();
          await page.getByRole("button", { name: "取消", exact: true }).click();
          await report.getByRole("heading", { name: "浏览器 Agent 对照", exact: true }).waitFor();
          await request(`agents/${profile.id}`, "PUT", { ...config, revision: updated.revision, skills: [second], systemPrompt: "EVAL_FIXED_OWNER 严格引用原文，并保留未知负责人。" });
          const { version: fixedVersion } = await request(`agents/${profile.id}/versions`, "POST", {});
          await report.getByRole("button", { name: "发起复测", exact: true }).click();
          await page.getByLabel("候选版本", { exact: true }).click();
          await page.getByRole("option", { name: "v3", exact: true }).click();
          await page.getByRole("button", { name: "运行评测", exact: true }).click();
          await report.getByRole("heading", { name: "复测 · 浏览器 Agent 对照", exact: true }).waitFor();
          await report.getByText("未检出退步", { exact: true }).waitFor();
          const { data: records } = await request("evaluations/history");
          const retest = await finish(records.items.find((record: { name: string }) => record.name === "复测 · 浏览器 Agent 对照").id, 4);
          expect(retest).toMatchObject({ sourceEvaluationId: evidence.report.id, datasetHash: evidence.report.datasetHash,
            samplesPerCase: 2, target: { ...evidence.report.target, candidate: fixedVersion.id } });
          const originalRunIds = new Set(evidence.report.results.map((row: { runId: string }) => row.runId));
          expect(retest.results.every(row => !originalRunIds.has(row.runId))).toBe(true);
          await report.getByRole("button", { name: "查看来源评测", exact: true }).click();
          await report.getByRole("heading", { name: "浏览器 Agent 对照", exact: true }).waitFor();
          await report.getByRole("button", { name: "配置差异", exact: true }).click();
          await configuration.getByRole("button", { name: "显示完整内容", exact: true }).click();
          await configuration.getByText('"modelId": "evaluation-provider",', { exact: true }).first().waitFor();
          await report.getByRole("button", { name: "配置差异", exact: true }).click();
          const cases = page.getByRole("navigation", { name: "用例列表" });
          const comparison = page.getByRole("region", { name: "用例对比" });
          await cases.getByRole("button", { name: /缺失负责人/ }).click();
          await page.getByLabel("查看采样", { exact: true }).click();
          await page.getByRole("option", { name: "第 2 次", exact: true }).click();
          const beforeOutput = comparison.getByRole("region", { name: "基线 · v1" });
          const afterOutput = comparison.getByRole("region", { name: "候选 · v2" });
          await beforeOutput.getByText("null", { exact: true }).waitFor();
          await afterOutput.getByText("李明", { exact: true }).waitFor();
          expect((await beforeOutput.boundingBox())!.x).toBeLessThan((await afterOutput.boundingBox())!.x);
          await report.getByRole("button", { name: "加入回归集", exact: true }).click();
          await page.getByLabel("目标回归集", { exact: true }).click();
          await page.getByRole("option", { name: "新建回归集", exact: true }).click();
          await page.getByLabel("回归集名称", { exact: true }).fill("浏览器回归集");
          await report.getByRole("button", { name: "保存到草稿", exact: true }).click();
          await report.getByRole("button", { name: "查看回归集", exact: true }).click();
          const library = page.getByRole("region", { name: "回归集管理" });
          await library.getByRole("button", { name: "发布用例集版本", exact: true }).click();
          await library.getByRole("heading", { name: "浏览器回归集 · v1", exact: true }).waitFor();
          await library.getByRole("button", { name: "缺失负责人", exact: true }).click();
          await library.getByRole("button", { name: "查看失败来源", exact: true }).click();
          await expect.poll(() => page.getByLabel("查看采样", { exact: true }).innerText()).toBe("第 2 次");

          await comparison.getByRole("tab", { name: "运行差异", exact: true }).click();
          const runDiff = comparison.getByRole("tabpanel", { name: "运行差异" });
          await runDiff.getByText("断言失败", { exact: true }).waitFor();
          await runDiff.getByText('"owner": null', { exact: true }).waitFor();
          await runDiff.getByText('"owner": "李明"', { exact: true }).waitFor();
          await comparison.getByRole("tab", { name: "原始 JSON", exact: true }).click();
          const raw = comparison.getByRole("tabpanel", { name: "原始 JSON" });
          await raw.getByText(/"owner": null/).waitFor();
          await raw.getByText(/"owner": "李明"/).waitFor();
          await comparison.getByRole("tab", { name: "断言", exact: true }).click();
          await comparison.getByText('实际 "李明"', { exact: true }).waitFor();
          await afterOutput.getByRole("button", { name: "查看运行", exact: true }).click();
          const drawer = page.getByRole("dialog", { name: "Workflow 运行详情" });
          await drawer.getByText("运行输出", { exact: true }).waitFor();
          await drawer.getByText(evidence.report.results[3].runId, { exact: true }).waitFor();
          await drawer.getByRole("button", { name: "关闭详情", exact: true }).click();
          await cases.getByRole("button", { name: /缺失负责人/ }).waitFor();
          await back.click();
          await history.getByRole("button", { name: /Agent 输出原文对照/ }).click();
          await afterOutput.getByRole("heading", { name: /模型原文/ }).waitFor();
          await afterOutput.getByText("{}", { exact: true }).waitFor();
          await cases.getByRole("button", { name: /普通输出/ }).click();
          await afterOutput.getByText("李明", { exact: true }).waitFor();
          expect(await afterOutput.getByRole("heading", { name: /模型原文/ }).count()).toBe(0);
          await back.click();
          await history.getByRole("button", { name: /Skill 版本对照/ }).click();
          await report.getByRole("columnheader", { name: "无 Skill", exact: true }).waitFor();
          await page.setViewportSize({ width: 760, height: 860 });
          await report.getByRole("button", { name: "缺失负责人", exact: true }).click();
          await details.getByText('实际 "李明"', { exact: true }).first().waitFor();
          await details.getByRole("button", { name: "运行差异", exact: true }).click();
          await details.getByRole("region", { name: "输出 JSON 差异" }).getByText('"owner": "李明"', { exact: true }).waitFor();
          await details.getByRole("button", { name: "关闭用例详情", exact: true }).click();
          await back.click();
          await history.getByRole("button", { name: "Workflow 版本对照", exact: true }).click();
          await report.getByRole("button", { name: "配置差异", exact: true }).click();
          await configuration.getByText('"name": "改名后的工作流",', { exact: true }).waitFor();
          await report.getByRole("button", { name: "输出", exact: true }).click();
          await details.getByRole("button", { name: "运行差异", exact: true }).click();
          await details.getByRole("region", { name: "输出 JSON 差异" }).getByText("内容一致", { exact: true }).waitFor();
          await details.getByRole("button", { name: "关闭用例详情", exact: true }).click();
          await back.click();
          await page.getByRole("button", { name: "新建评测", exact: true }).click();
          await form.getByRole("button", { name: "Agent", exact: true }).click();
          await page.getByRole("option", { name: profile.name, exact: true }).click();
          await page.getByLabel("实验名称", { exact: true }).fill("运行固定回归集");
          await page.getByLabel("验收版本", { exact: true }).click();
          await page.getByRole("option", { name: "v3", exact: true }).click();
          await form.getByRole("button", { name: "质量门禁", exact: true }).click();
          await form.getByLabel("候选最低通过率（%）", { exact: true }).fill("105");
          await page.getByRole("button", { name: "从回归集选择", exact: true }).click();
          await page.getByLabel("回归集版本", { exact: true }).click();
          await page.getByRole("option", { name: "浏览器回归集 · v1", exact: true }).click();
          await page.getByText("1 条用例 · 计划运行 1 次", { exact: true }).waitFor();
          await page.getByRole("button", { name: "运行评测", exact: true }).click();
          await form.getByText("门禁的候选最低通过率须为 1 至 100 的整数。", { exact: true }).waitFor();
          await form.getByLabel("候选最低通过率（%）", { exact: true }).fill("80");
          await form.getByRole("button", { name: "运行评测", exact: true }).click();
          await report.getByRole("heading", { name: "运行固定回归集", exact: true }).waitFor();
          await report.getByText("验收通过", { exact: true }).waitFor();
          await report.getByRole("region", { name: "质量门禁" }).getByText("候选通过率 ≥ 80%", { exact: true }).waitFor();
          await report.getByRole("button", { name: "浏览器回归集 · v1", exact: true }).click();
          await library.getByRole("heading", { name: "浏览器回归集 · v1", exact: true }).waitFor();
          await back.click();
          await history.getByRole("button", { name: "固定回归集门禁", exact: true }).click();
          await report.getByText("门禁未通过", { exact: true }).waitFor();
          await report.getByRole("region", { name: "质量门禁" }).getByText(/候选通过率为 0%，低于 80%/).waitFor();
          await back.click();
          await history.getByRole("button", { name: "工具参数对照", exact: true }).click();
          await comparison.getByRole("tab", { name: "断言", exact: true }).click();
          await comparison.getByText("实际匹配 0 次", { exact: true }).waitFor();
          await comparison.getByRole("tab", { name: "运行差异", exact: true }).click();
          const toolDiff = comparison.getByRole("region", { name: "工具调用差异" });
          await toolDiff.getByText('"path": "fixture-record.txt"', { exact: true }).waitFor();
          await toolDiff.getByText('"path": "wrong-record.txt"', { exact: true }).waitFor();
          await evaluateDialogue();
          await back.click();
          await history.getByRole("button", { name: "项目更正多轮对照", exact: true }).click();
          await cases.getByRole("button", { name: /更正项目后沿用历史/ }).click();
          const dialogue = report.getByRole("region", { name: "多轮对话对比" });
          await dialogue.getByLabel("查看对话轮次", { exact: true }).click();
          await dialogue.getByRole("option", { name: "第 3 轮", exact: true }).click();
          await dialogue.getByRole("region", { name: "基线 · v1" }).getByText("实际匹配 0 次", { exact: true }).waitFor();
          await dialogue.getByRole("region", { name: "候选 · v2" }).getByText("实际匹配 1 次", { exact: true }).waitFor();
          await dialogue.getByRole("button", { name: "本轮版本差异", exact: true }).click();
          await dialogue.getByRole("region", { name: "本轮回答差异" }).getByText('"owner": "河湾"', { exact: true }).waitFor();
          await dialogue.getByRole("region", { name: "本轮工具调用差异" }).getByText('"path": "plan.json"', { exact: true }).waitFor();


        } finally { await browser.close(); }
      } finally {
        for (const server of [gateway, staticServer]) {
          server.closeAllConnections();
          await new Promise<void>(resolve => server.close(() => resolve()));
        }
      }
    }

  } finally {
    hold.resolve();
    cancellationHold.resolve();
    await closeBff();
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, "exit");
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 4_000);
      try { await stopped; } finally { clearTimeout(timer); }
    }
    modelServer.closeAllConnections();
    await new Promise<void>(resolve => modelServer.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 90_000);
