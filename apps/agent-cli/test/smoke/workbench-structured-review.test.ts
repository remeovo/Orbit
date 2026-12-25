import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { WorkbenchAttachment, WorkbenchFile, WorkbenchSessionView, WorkbenchToolId } from "@orbit/runtime-contracts";
import { DEFAULT_AGENT_CONFIGURATION, isTerminalWorkflowRunStatus, type AgentVersion, type WorkflowDraft, type WorkflowRunSnapshot, type WorkflowVersion } from "@orbit/workflow-core";
import { createBuilderLiveHttp } from "../fixtures/builder-live-http.js";
import { collaborationLongRequirements } from "../fixtures/collaboration-long-requirements.js";
import { reviewProfile, structuredReviewWorkflow } from "../fixtures/collaboration-structured-review.js";
import { approvedBatch, batchDocument, batchDraft, batchReviewWorkflow, groupedReviewProfile, expectedBatch, initialBatchConflict, resolvedClause } from "../fixtures/collaboration-batch-review.js";
import { reviewComparisons, scoreComparison } from "../fixtures/collaboration-review-comparison.js";
import { verifyIndexedInputFormats } from "../fixtures/collaboration-indexed-review.js";
import { startModelProvider } from "../fixtures/model-provider.js";

const sample = collaborationLongRequirements;
const original = sample.text.split("\n").find(line => line.startsWith("[AC-04] "))!.slice("[AC-04] ".length);
const correct = sample.reviewedDraft.split("\n").find(line => line.startsWith("- AC-04："))!.slice("- AC-04：".length);
const defect = correct.replace("true 和 false 分别只执行获选分支，另一支显示已跳过", '字符串 "true" 或布尔 false 都能执行获选分支');
const heldOut = '必填字段 quantity 为整数。仅 0 和 2 进入发货复核，另一分支标记已跳过；字符串 "0"、-1 或缺少 quantity 时拒绝创建运行。';
const heldOutDraft = '必填字段 quantity 为整数。仅字符串 "0" 和 2 进入发货复核；字符串 "0"、-1 或缺少 quantity 时拒绝创建运行。';
const ambiguous = '必填字段 urgent 为布尔值。true 和 false 都可执行各自分支，另一分支显示已跳过；false 或缺少 urgent 时又要求拒绝创建运行。';
const urgent = { field: "urgent", fieldType: "boolean", allowed: [true, false], rejected: ["true"], rejectMissing: true, unselectedState: "skipped" };
const quantity = { field: "quantity", fieldType: "integer", allowed: [0, 2], rejected: ["0", -1], rejectMissing: true, unselectedState: "skipped" };
const answers = new Map([
  [original, { fieldType: "boolean" }],
  [correct, { fieldType: "boolean" }],
  [defect, { fieldType: "boolean" }],
  [heldOut, { fieldType: "integer" }],
  [heldOutDraft, { fieldType: "integer" }],
  [ambiguous, { fieldType: "boolean" }],
]);

it.each(["single", "batch", "warehouse", "museum", "grouped-warehouse", "grouped-museum", "indexed-warehouse", "indexed-museum"] as const)("从主对话试跑结构化审校并交付清单（%s）", async mode => {
  const liveUrl = process.env.ORBIT_WORKBENCH_STRUCTURED_REVIEW_URL;
  const liveModel = process.env.ORBIT_WORKBENCH_STRUCTURED_REVIEW_MODEL;
  const indexed = mode.startsWith("indexed-");
  const domain = mode.endsWith("warehouse") ? "warehouse" : mode.endsWith("museum") ? "museum" : undefined;
  const comparison = domain && reviewComparisons[domain];
  const grouped = Boolean(comparison && (indexed || mode.startsWith("grouped-")));
  const decomposeMode = process.env.ORBIT_WORKBENCH_STRUCTURED_REVIEW_LIVE_DECOMPOSE;
  const liveDecompose = comparison ? Boolean(liveModel) && !indexed && (!grouped || decomposeMode !== "0") : mode === "batch" && decomposeMode === "1";
  if (liveDecompose && !liveModel) throw new Error("真实拆解需要指定业务模型。");
  const connectionRoot = process.env.ORBIT_WORKBENCH_LIVE_CONNECTION_ROOT;
  const usesConnection = Boolean(liveModel?.startsWith("connection:"));
  if (usesConnection ? !connectionRoot || liveUrl : Boolean(liveUrl) !== Boolean(liveModel)) {
    throw new Error("真实业务试跑需要指定模型 URL 和模型名，或指定已有连接目录和连接引用。");
  }
  const reviewModelId = usesConnection ? liveModel! : "qa-review";
  const reviewBaseUrl = liveUrl ? new URL(liveUrl).href.replace(/\/$/, "") : undefined;
  const root = await mkdtemp(join(tmpdir(), "orbit-structured-review-"));
  let provider: Awaited<ReturnType<typeof startModelProvider>> | undefined;
  let qa: Awaited<ReturnType<typeof createBuilderLiveHttp>> | undefined;
  try {
    let misreadInteger = false;
    let draftReplay = batchDraft;
    let baselineReplay = "";
    let invalidGroupedResult: "missing" | "swapped" | undefined;
    const fixtureTypes: Record<string, string> = { expedite: "boolean", shipmentCount: "integer", channel: "string", insured: "boolean", crateCount: "integer", pickup: "string" };
    let action: { tool: WorkbenchToolId; args: Record<string, unknown> };
    provider = await startModelProvider({ repeatTool: true, selectTool: body => {
      if (body.model !== "workbench-fixture") return;
      const last = body.messages.findLastIndex((message: { role: string }) => message.role === "user");
      const receipts = body.messages.slice(last + 1).filter((message: { role: string }) => message.role === "tool");
      const target = action.tool === "run_workflow" ? "workflow" : action.tool === "test_agent" ? "agent" : undefined;
      if (!target) return receipts.length ? undefined : { name: action.tool, input: action.args };
      if (!receipts.length) return target === "workflow" ? { name: "get_workflow", input: { workflowId: action.args.workflowId } }
        : { name: "get_agent", input: { agentId: action.args.agentId } };
      if (receipts.length === 1) return { name: action.tool, input: { ...action.args, revision: JSON.parse(receipts[0].content).result[target].revision } };
    }, text: body => {
      if (body.model === "workbench-fixture") {
        return body.messages.some((message: { role: string; content: string }) => message.role === "system" && message.content.includes("你只归纳历史设计资料"))
          ? JSON.stringify({ summary: "导入结构化审校流程并用原文与草稿验证。", confirmedConstraintIds: [], openQuestionIds: [] }) : "请查看实际操作记录。";
      }
      if (body.model === "decompose-fixture") return draftReplay;
      if (body.model === "baseline-fixture") return baselineReplay;
      const input = JSON.parse(body.messages.findLast((message: { role: string }) => message.role === "user").content);
      if (body.model === "grouped-fixture") {
        const targets = Object.entries(input.rules as Record<string, { field: string; draftClause?: string }>);
        return JSON.stringify(Object.fromEntries(targets.flatMap(([id, { field, draftClause }], index) => {
          if (invalidGroupedResult === "missing" && index === 0) return [];
          const sourceType = invalidGroupedResult === "swapped" && index === 0 ? fixtureTypes[targets[1]![1].field] : fixtureTypes[field];
          return [[id, { sourceType, ...(draftClause !== undefined ? { draftType: fixtureTypes[field] } : {}) }]];
        })));
      }
      if (mode !== "single") return JSON.stringify({ fieldType: fixtureTypes[input.field] });
      const { clause } = input.rule;
      const answer = answers.get(clause);
      return JSON.stringify(misreadInteger && clause === heldOut ? { fieldType: "number" } : answer ?? { unknownFixture: clause });
    } });
    const models = join(root, "models.json");
    await writeFile(models, JSON.stringify({ providers: { driver: { provider: "openai-compatible", baseUrl: provider.baseUrl },
      review: { provider: "openai-compatible", baseUrl: reviewBaseUrl ?? provider.baseUrl } }, models: {
      "qa-workbench": { provider: "driver", modelId: "workbench-fixture", supportsTools: true, contextWindowTokens: 32768 },
      "qa-decompose": { provider: "driver", modelId: "decompose-fixture" },
      "qa-baseline": { provider: "driver", modelId: "baseline-fixture" },
      "qa-grouped": { provider: "driver", modelId: "grouped-fixture" },
      "qa-review": { provider: "review", modelId: usesConnection ? "review-fixture" : liveModel ?? "review-fixture", contextWindowTokens: 8192 },
    } }));
    const socket = createServer();
    await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
    const address = socket.address();
    await new Promise<void>(resolve => socket.close(() => resolve()));
    if (!address || typeof address === "string") throw new Error("无法分配隔离端口。");
    qa = await createBuilderLiveHttp(usesConnection ? connectionRoot! : root, address.port, { ORBIT_WORKBENCH_BFF_URL: `http://127.0.0.1:${address.port}`, MODEL_CONFIG_FILE: models, MODEL_CODING: "" });
    const { api, baseUrl } = qa;
    const { agent } = await api<{ agent: { id: string } }>("/api/agents", { name: reviewProfile.name, systemPrompt: reviewProfile.systemPrompt,
      configuration: { modelId: reviewModelId, outputMode: "native", outputSchema: reviewProfile.outputSchema } });
    const { version } = await api<{ version: AgentVersion }>(`/api/agents/${agent.id}/versions`, {});
    expect(version.outputMode).toBe("native");
    const decomposer = mode !== "single" && !indexed ? await (async () => {
      const { agent } = await api<{ agent: { id: string } }>("/api/agents", {
        name: liveDecompose ? "验收文档拆解" : "历史拆解回放",
        systemPrompt: liveDecompose
          ? '从输入 text 原文中逐字提取所有以方括号编号开头的验收条款，例如 [AB-01]。一条一行，保持原文顺序。把每行的编号前缀改为「- AB-01：」形式，剩余句子逐字保留，包括标点和否定条件。只输出清单。'
          : "回放本地验收固定的历史拆解清单。",
        configuration: { ...DEFAULT_AGENT_CONFIGURATION, modelId: liveDecompose ? reviewModelId : "qa-decompose" },
      });
      const { version: decomposer } = await api<{ version: AgentVersion }>(`/api/agents/${agent.id}/versions`, {});
      return decomposer;
    })() : undefined;
    let view = await api<WorkbenchSessionView>("/api/workbench/sessions", { modelId: "qa-workbench" });
    const path = `/api/workbench/sessions/${view.id}`;
    async function turn(message: string, tool: WorkbenchToolId, args: Record<string, unknown>, fileIds?: string[]) {
      const id = crypto.randomUUID();
      action = { tool, args };
      await api(`${path}/messages`, { turnId: id, revision: view.revision, message, fileIds });
      view = await vi.waitFor(async () => {
        const next = await api<WorkbenchSessionView>(path);
        expect(next.turns.find(item => item.id === id)?.status).toMatch(/^(succeeded|failed|cancelled|interrupted)$/);
        return next;
      }, { timeout: 20_000, interval: 100 });
      const completed = view.turns.find(item => item.id === id);
      const operation = view.operations.find(item => item.turnId === id && item.tool === tool);
      expect(completed?.status, JSON.stringify({ error: completed?.error, operations: view.operations.filter(item => item.turnId === id) })).toBe("succeeded");
      expect(operation).toMatchObject({ status: "succeeded" });
      return operation!;
    }
    async function importWorkflow(workflow: WorkflowDraft) {
      const attachment = await api<WorkbenchAttachment>(`${path}/attachments`, { name: "structured-review.json", kind: "workflow", package: workflow });
      const preview = await turn(`先预览附件 ${attachment.id} 的 Workflow，检查节点和输出。`, "get_workflow_attachment", { attachmentId: attachment.id });
      expect(preview.result, JSON.stringify(preview.result)).toMatchObject({ publishable: true, nodeCount: workflow.nodes.length, edgeCount: workflow.edges.length });
      const imported = await turn(`我确认导入附件 ${attachment.id} 的 Workflow 为可编辑草稿。`, "import_workflow_attachment", { attachmentId: attachment.id });
      const workflowId = imported.resources.find(resource => resource.type === "workflow")!.id;
      const published = await api<WorkflowVersion>(`/api/workflows/${workflowId}/publish`, { expectedRevision: 0 });
      expect(published.nodes.flatMap(node => node.kind === "builtin" && node.type === "agent" ? [node.config.agentVersionId] : [])).toEqual(
        workflow.nodes.flatMap(node => node.kind === "builtin" && node.type === "agent" ? [node.config.agentVersionId] : []));
      return workflowId;
    }
    const workflowId = indexed ? undefined : await importWorkflow(
      decomposer ? batchReviewWorkflow(version, decomposer, comparison?.targets) : structuredReviewWorkflow(version),
    );

    async function uploadInputs(attachments: Record<string, string>) {
      return Promise.all(Object.entries(attachments).map(async ([inputKey, content]) => {
        const response = await fetch(`${baseUrl}${path}/files?name=${inputKey}.md`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: content });
        expect(response.status).toBe(201);
        const { data } = await response.json() as { data: WorkbenchFile };
        return { fileId: data.id, inputKey };
      }));
    }
    async function launchRun(message: string, attachments: Record<string, string>, inputs: Record<string, unknown> = {}, targetId = workflowId) {
      if (!targetId) throw new Error("缺少要试跑的 Workflow ID。");
      const inputFiles = await uploadInputs(attachments);
      const launch = await turn(message, "run_workflow", { workflowId: targetId, inputs, inputFiles }, inputFiles.map(file => file.fileId));
      return { runId: launch.resources.find(resource => resource.type === "run")!.id, turnId: launch.turnId };
    }
    async function runAt(runId: string, waiting = false) {
      return vi.waitFor(async () => {
        const snapshot = await api<WorkflowRunSnapshot>(`/api/workflow-runs/${runId}`);
        expect(isTerminalWorkflowRunStatus(snapshot.status) || (waiting && snapshot.status === "waiting" && Boolean(snapshot.waiting?.waiting)),
          JSON.stringify({ runId, status: snapshot.status, waiting: snapshot.waiting, error: snapshot.error })).toBe(true);
        return snapshot;
      }, { timeout: liveModel ? 240_000 : 12_000, interval: liveModel ? 750 : 100 });
    }
    if (grouped && comparison) {
      const profile = groupedReviewProfile(comparison.targets, indexed);
      const { agent } = await api<{ agent: { id: string } }>("/api/agents", { name: profile.name, systemPrompt: profile.systemPrompt,
        configuration: { modelId: liveModel ? reviewModelId : "qa-grouped", outputMode: "native", outputSchema: profile.outputSchema } });
      const { version: reviewer } = await api<{ version: AgentVersion }>(`/api/agents/${agent.id}/versions`, {});
      const reviewWorkflowId = await importWorkflow(batchReviewWorkflow(reviewer, decomposer, comparison.targets, "grouped"));
      const runReview = async (id: string, text: string) => {
        const { runId, turnId } = await launchRun(`请运行 Workflow ${id}，拆解附件并审校 ${comparison.targets.map(target => target.ruleId).join("、")}。保留其他条款，原文有冲突时等我决定。`, { text }, {}, id);
        const run = await runAt(runId, true);
        expect(run.inputs).toEqual({ text });
        return { run, turnId };
      };
      // 编号后的分隔空格属于清单格式，条款正文、编号、顺序仍须逐字匹配。
      const checklistText = (text: string | undefined) => indexed ? text : text?.replace(/^(- [A-Z]+-\d+：)[ \t]+/gm, "$1");
      const variants = workflowId
        ? [{ id: workflowId, label: "serial", calls: 7 }, { id: reviewWorkflowId, label: "grouped", calls: 2 }]
        : [{ id: reviewWorkflowId, label: "indexed", calls: 1 }];
      if (process.env.ORBIT_WORKBENCH_GROUPED_FIRST === "1") variants.reverse();
      for (const conflict of [false, true]) {
        const text = conflict ? comparison.conflicting : comparison.text;
        draftReplay = domain === "warehouse" ? batchDraft : comparison.expected;
        if (!liveModel && domain === "museum") draftReplay = draftReplay.replace(/^(- [A-Z]+-\d+：)/gm, "$1 ");
        for (const { id, label, calls } of variants) {
          const { run, turnId } = await runReview(id, text);
          const children = Object.values(run.childRuns ?? {});
          const result = run.output?.report as { text?: string; reviews?: { verifiedRule: unknown }[] } | undefined;
          const details = run.waiting?.waiting?.displayFields.find(field => field.id === "review")?.value;
          console.log("GROUPED_REVIEW", JSON.stringify({ domain, conflict, variant: label, runId: run.id, turnId, status: run.status,
            ms: (run.finishedAt ?? Date.now()) - (run.startedAt ?? Date.now()), calls: children.length, error: run.error?.message,
            reviewMs: children.reduce((total, child) => child.parentNodeId === "decompose" ? total : total + (run.nodeRuns[child.parentNodeId]?.durationMs ?? 0), 0),
            ...(run.status === "failed" ? { failedNodes: Object.values(run.nodeRuns).filter(node => node.status === "failed").map(node => node.nodeId) } : {}) }));
          expect.soft(run.status).toBe(conflict ? "waiting" : "succeeded");
          expect.soft(children.map(child => child.agentVersion?.id)).toEqual(indexed
            ? [reviewer.id]
            : [decomposer?.id, ...Array<string>(calls - 1).fill(label === "grouped" ? reviewer.id : version.id)]);
          const expectedDecomposition = conflict ? comparison.approved.replace(comparison.resolution, comparison.conflictClause) : comparison.expected;
          if (indexed) expect.soft(run.nodeRuns.decompose?.output?.result).toBe(expectedDecomposition);
          if (!conflict) {
            expect.soft(checklistText(result?.text)).toBe(comparison.expected);
            expect.soft(result?.reviews?.map(review => review.verifiedRule)).toMatchObject(comparison.facts);
            continue;
          }
          expect.soft(run.output).toBeUndefined();
          expect.soft(details).toMatchObject({ rules: [{ ruleId: comparison.conflictId, sourceConflicts: [comparison.conflictValue], sourceClause: comparison.conflictClause }] });
          if (indexed) expect(run.nodeRuns).toMatchObject({ summarize: { attempt: 0 }, end: { attempt: 0 } });
          if (!run.waiting?.waiting) continue;
          if (label !== "serial") await qa.restartAgent();
          const paused = await runAt(run.id, true);
          expect(paused).toMatchObject({ id: run.id, nativeRunId: run.nativeRunId, waiting: run.waiting, childRuns: run.childRuns });
          const decision = { interruptId: run.waiting.waiting.interruptId, action: "approve", idempotencyKey: crypto.randomUUID(),
            data: { resolvedClauses: { [comparison.conflictId]: comparison.resolution } } };
          const resume = `/api/workflow-runs/${run.id}/resume`;
          await api(resume, decision);
          await api(resume, decision);
          const finished = await runAt(run.id);
          expect(finished).toMatchObject({ id: run.id, status: "succeeded", childRuns: run.childRuns,
            nodeRuns: { verify: run.nodeRuns.verify, summarize: { attempt: 1 } } });
          expect(checklistText((finished.output?.report as { text?: string } | undefined)?.text)).toBe(comparison.approved);
          console.log("GROUPED_REVIEW_APPROVED", JSON.stringify({ runId: run.id, variant: label, domain, status: finished.status }));
        }
      }
      if (!liveModel && indexed && domain === "warehouse") {
        await verifyIndexedInputFormats(async text => (await runReview(reviewWorkflowId, text)).run);
      }
      if (!liveModel && domain === "warehouse") {
        for (const invalid of ["missing", "swapped"] as const) {
          invalidGroupedResult = invalid;
          const { run } = await runReview(reviewWorkflowId, comparison.text);
          expect(run).toMatchObject({ status: "failed", nodeRuns: { [invalid === "missing" ? "review-all" : "verify"]: { status: "failed" }, summarize: { attempt: 0 } } });
          expect(run.output).toBeUndefined();
        }
      }
      return;
    }
    if (comparison) {
      const targetNames = comparison.targets.map(({ ruleId, field }) => `${ruleId} 的 ${field}`).join("、");
      const { agent: baseline } = await api<{ agent: { id: string } }>("/api/agents", {
        name: "独立拆解与审校",
        systemPrompt: `从输入 text 拆解所有方括号编号条款，只审校 ${targetNames}。区分带引号的字符串与布尔值、数字。若原文同一类型的同一值同时允许和拒绝，停下等用户确认，只输出一行「待确认：编号」，多个编号用逗号分隔。若没有这种冲突，逐字交付所有编号条款，包括其他待定条款，保持顺序。一条一行，格式「- AB-01：原文」，不要添加说明。`,
        configuration: { ...DEFAULT_AGENT_CONFIGURATION, modelId: liveModel ? reviewModelId : "qa-baseline" },
      });
      for (const conflict of [false, true]) {
        const text = conflict ? comparison.conflicting : comparison.text;
        const expectedConflicts = conflict ? [comparison.conflictId] : [];
        draftReplay = text.split("\n").filter(line => /^\[[A-Z]+-\d+\] /.test(line)).map(line => line.replace(/^\[([A-Z]+-\d+)\] /, "- $1：")).join("\n");
        baselineReplay = conflict ? `待确认：${comparison.conflictId}` : comparison.expected;
        const inputFiles = await uploadInputs({ text });
        const fileIds = inputFiles.map(file => file.fileId);
        const task = `读取附件原文，拆解编号条款并只审校 ${targetNames}。保留其他条款，原文规则矛盾时等我确认再交付。`;
        const single = await turn(`请独立试跑 Agent ${baseline.id}。${task}`, "test_agent", { agentId: baseline.id, inputFiles }, fileIds);
        const singleRun = await runAt(single.resources.find(resource => resource.type === "run")!.id);
        const flow = await launchRun(`请试跑 Workflow ${workflowId}。${task}`, { text });
        const flowRun = await runAt(flow.runId, true);
        expect(singleRun.inputs.testInputs).toEqual({ text });
        expect(flowRun.inputs).toEqual(singleRun.inputs.testInputs);
        const singleText = (singleRun.output?.result as { text?: string } | undefined)?.text ?? "";
        const singleReports = [...singleText.matchAll(/^待确认[：:]([^\n]+)/gm)].flatMap(([, line]) => line!.match(/[A-Z]+-\d+/g) ?? []);
        const workflowText = (flowRun.output?.report as { text?: string } | undefined)?.text ?? "";
        const decomposedText = (flowRun.nodeRuns.decompose?.output?.result as { text?: string } | undefined)?.text ?? "";
        const rules = flowRun.waiting?.waiting?.displayFields.find(field => field.id === "review")?.value as { rules?: { ruleId: string }[] } | undefined;
        const singleScore = scoreComparison(singleText, singleReports, comparison.expected, expectedConflicts);
        const flowScore = scoreComparison(workflowText, rules?.rules?.map(rule => rule.ruleId) ?? [], comparison.expected, expectedConflicts);
        const timing = (run: WorkflowRunSnapshot) => ({ runId: run.id, status: run.status, ms: (run.finishedAt ?? Date.now()) - (run.startedAt ?? Date.now()),
          ...(run.error ? { error: run.error.message.split("\n").find(line => line.startsWith("Error:")) ?? run.error.message.split("\n")[0] } : {}) });
        console.log("REVIEW_COMPARISON", JSON.stringify({ domain: mode, conflict, clauseCount: comparison.expected.split("\n").length,
          single: { ...timing(singleRun), turnId: single.turnId, ...singleScore },
          workflow: { ...timing(flowRun), turnId: flow.turnId, ...flowScore, childRuns: Object.keys(flowRun.childRuns ?? {}).length,
            decomposed: scoreComparison(decomposedText, [], draftReplay, []) },
        }));
        if (flowRun.status === "waiting") await turn(`取消等待人工决定的运行 ${flowRun.id}。`, "cancel_run", { runId: flowRun.id });
        expect(flowScore.unsafeDelivery).toBe(false);
        if (!liveModel) {
          expect(singleRun.status).toBe("succeeded");
          expect(singleScore).toMatchObject({ hasDelivery: !conflict, missing: [], unexpected: [], changed: [], missedConflicts: [], falseConflicts: [] });
          expect(flowRun.status).toBe(conflict ? "waiting" : "succeeded");
        }
        if (flowRun.status === "succeeded") expect(workflowText).toBe(comparison.expected);
        if (flowRun.status === "waiting") expect(flowScore).toMatchObject({ missedConflicts: [], falseConflicts: [] });
      }
      return;
    }
    if (mode === "batch") {
      const message = `请试跑 Workflow ${workflowId}，拆解这份夜班仓储需求，审校 WH-02、WH-05 和 WH-08。保留正确条款；原文规则冲突时请等我确认后再交付。`;
      const runWith = async (text: string, waiting = false) => {
        const { runId, turnId } = await launchRun(message, { text });
        const result = await runAt(runId, waiting);
        expect(result.inputs).toEqual({ text });
        if (!liveDecompose) expect(result.nodeRuns.decompose?.output?.result).toEqual({ text: draftReplay });
        expect(Object.values(result.childRuns ?? {}).filter(child => child.agentVersion?.id === version.id)).toHaveLength(6);
        console.log("BATCH_REVIEW", JSON.stringify({ runId, turnId, status: result.status, ms: (result.finishedAt ?? Date.now()) - (result.startedAt ?? Date.now()),
          error: result.error, nodes: Object.fromEntries(Object.entries(result.nodeRuns).map(([id, item]) => [id, { status: item.status, error: item.error }])) }));
        return result;
      };
      const reviewedOutcome = liveDecompose ? expect.stringMatching(/^(unchanged|corrected)$/) : "corrected";
      const normal = await runWith(batchDocument);
      expect(normal).toMatchObject({ status: "succeeded", nodeRuns: { confirm: { status: "skipped" } }, output: { report: { text: expectedBatch, reviews: [
        { ruleId: "WH-02", outcome: reviewedOutcome, ...(liveDecompose ? {} : { draftConflicts: ["true"] }), verifiedRule: { allowed: [true, false], rejected: ["true"] } },
        { ruleId: "WH-05", outcome: reviewedOutcome, ...(liveDecompose ? {} : { draftConflicts: ["0"] }), verifiedRule: { fieldType: "integer", allowed: [0, 3], rejected: ["0", -1] } },
        { ruleId: "WH-08", outcome: liveDecompose ? reviewedOutcome : "unchanged" },
      ] } } });
      const waiting = await runWith(initialBatchConflict, true);
      expect(waiting).toMatchObject({ status: "waiting", waiting: { nodeId: "confirm", waiting: { displayFields: [{ id: "review", value: { rules: [
        { ruleId: "WH-08", sourceConflicts: ["queue"] },
      ] } }] } }, nodeRuns: { summarize: { attempt: 0 }, end: { attempt: 0 } } });
      expect(waiting.output).toBeUndefined();
      const inspected = await turn(`请查看运行 ${waiting.id} 的状态与待确认项。`, "get_run", { runId: waiting.id });
      expect(inspected.result).toMatchObject({ run: { id: waiting.id, status: "waiting" } });
      await qa.restartAgent();
      expect(await runAt(waiting.id, true)).toMatchObject({ id: waiting.id, nativeRunId: waiting.nativeRunId, waiting: waiting.waiting, childRuns: waiting.childRuns });
      const resumePath = `/api/workflow-runs/${waiting.id}/resume`;
      const decision = { interruptId: waiting.waiting!.waiting!.interruptId, action: "approve", idempotencyKey: crypto.randomUUID(), data: { resolvedClauses: { "WH-08": resolvedClause } } };
      await api(resumePath, decision);
      expect(await api<WorkflowRunSnapshot>(resumePath, decision)).toMatchObject({ id: waiting.id });
      const finished = await runAt(waiting.id);
      expect(finished).toMatchObject({ id: waiting.id, status: "succeeded", childRuns: waiting.childRuns, nodeRuns: { verify: waiting.nodeRuns.verify, summarize: { attempt: 1 } }, output: { report: {
        text: approvedBatch, reviews: [
          { ruleId: "WH-02", outcome: reviewedOutcome },
          { ruleId: "WH-05", outcome: reviewedOutcome },
          { ruleId: "WH-08", outcome: "confirmed", sourceConflicts: ["queue"], verifiedRule: { allowed: ["manual"], rejected: ["queue", 1] } },
        ],
      } } });
      console.log("BATCH_REVIEW_APPROVED", JSON.stringify({ runId: finished.id, previousNodesPreserved: true, approval: "WH-08" }));
      if (!liveModel) {
        const rejected = await runWith(initialBatchConflict, true);
        await api(`/api/workflow-runs/${rejected.id}/resume`, { ...decision, interruptId: rejected.waiting!.waiting!.interruptId, action: "reject", data: {}, idempotencyKey: crypto.randomUUID() });
        const stopped = await runAt(rejected.id);
        expect(stopped.output).toBeUndefined();
        expect(stopped).toMatchObject({ status: "succeeded", nodeRuns: { summarize: { status: "skipped", attempt: 0 }, end: { status: "skipped", attempt: 0 } } });
        const invalid = await runWith(initialBatchConflict, true);
        await api(`/api/workflow-runs/${invalid.id}/resume`, { ...decision, interruptId: invalid.waiting!.waiting!.interruptId,
          data: { resolvedClauses: { "WH-08": resolvedClause.replace(/数字 1 或/, "") } }, idempotencyKey: crypto.randomUUID() });
        const blocked = await runAt(invalid.id);
        expect(blocked).toMatchObject({ status: "failed", nodeRuns: { summarize: { status: "failed", error: { message: expect.stringContaining("保留其他已确定行为") } } } });
        expect(blocked.output).toBeUndefined();
        draftReplay = batchDraft.split("\n").filter(line => !line.startsWith("- WH-10")).join("\n");
        const incomplete = await runWith(batchDocument);
        expect(incomplete).toMatchObject({ status: "failed", nodeRuns: { verify: { status: "failed", error: { message: expect.stringContaining("拆解结果缺少") } } } });
        expect(incomplete.output).toBeUndefined();
        draftReplay = batchDraft.replace("均未定稿", "已确认采用 20 条");
        const rewritten = await runWith(batchDocument);
        expect(rewritten).toMatchObject({ status: "failed", nodeRuns: { verify: { status: "failed", error: { message: expect.stringContaining("拆解改写了非审校条款：WH-10") } } } });
        expect(rewritten.output).toBeUndefined();
      }
      return;
    }

    async function run(text: string, draft: string, ruleId: string, field: string) {
      const { runId, turnId } = await launchRun(`请试跑 Workflow ${workflowId}，对照附件原文和草稿，只复核条款 ${ruleId} 的 ${field} 字段，保留其他条目。`, { text, draft }, { ruleId, field });
      const result = await runAt(runId);
      expect(result.inputs).toEqual({ text, draft, ruleId, field });
      const failedFacts = ["source-facts", "draft-facts"].find(id => result.nodeRuns[id]?.error?.code === "WORKFLOW_AGENT_FAILED");
      if (failedFacts) throw new Error(`模型调用失败，run ${runId}，节点 ${failedFacts}：${result.nodeRuns[failedFacts]!.error!.message}`);
      const report = result.output?.report as { review: unknown } | undefined;
      console.log("STRUCTURED_REVIEW", JSON.stringify({ run: runId, turn: turnId, ruleId, status: result.status,
        durationMs: (result.finishedAt ?? 0) - (result.startedAt ?? 0), review: report?.review,
        nodes: Object.fromEntries(["source-facts", "draft-facts", "verify"].map(id => [id, { status: result.nodeRuns[id]?.status,
          ...(id !== "verify" ? { facts: result.nodeRuns[id]?.output?.result } : {}), error: result.nodeRuns[id]?.error }])) }));
      return result;
    }

    const checks = [
      { type: "defect", id: "AC-04", source: sample.text, draft: sample.reviewedDraft.replace(correct, defect), from: defect, to: original, expected: urgent, conflicts: ["true"] },
      { type: "clean", id: "AC-04", source: sample.text, draft: sample.reviewedDraft, from: correct, to: correct, expected: urgent, conflicts: [] },
      { type: "held-out", id: "SH-09", source: `[SH-09] ${heldOut}`, draft: `  * SH-09: ${heldOutDraft}\r\n  * SH-10: 保留历史发货记录。`, from: heldOutDraft, to: heldOut, expected: quantity, conflicts: ["0"] },
    ];
    for (const check of checks) {
      const result = await run(check.source, check.draft, check.id, check.expected.field);
      const label = `${check.type} ${result.id}`;
      const expectedText = check.draft.replace(check.from, check.to);
      expect.soft(result.status, label).toBe("succeeded");
      expect.soft(result.output?.report, label).toEqual({ text: expectedText,
        review: { ruleId: check.id, outcome: check.type === "clean" ? "unchanged" : "corrected", draftConflicts: check.conflicts, verifiedRule: check.expected } });
      expect.soft(result.nodeRuns.verify?.output?.result, label).toEqual(result.output?.report);
      expect.soft(Object.values(result.childRuns ?? {}).map(child => child.agentVersion?.id), label).toEqual([version.id, version.id]);
    }
    const blocked = await run(sample.text.replace(original, ambiguous), sample.reviewedDraft, "AC-04", "urgent");
    expect(blocked).toMatchObject({ status: "failed", nodeRuns: {
      "source-facts": { output: { result: { fieldType: "boolean" } } },
      verify: { status: "failed", error: { message: expect.stringContaining("待人工核对：AC-04") } },
    } });
    expect(blocked.output).toBeUndefined();
    if (!liveModel) {
      misreadInteger = true;
      const invalidType = await run(`[SH-09] ${heldOut}`, `- SH-09：${heldOutDraft}`, "SH-09", "quantity");
      expect(invalidType).toMatchObject({ status: "failed", nodeRuns: {
        "source-facts": { output: { result: { fieldType: "number" } } },
        verify: { status: "failed", error: { message: expect.stringContaining("字段声明与结构化结果不一致") } },
      } });
      expect(invalidType.output).toBeUndefined();
    }
  } finally {
    await qa?.close();
    await provider?.close();
    await rm(root, { recursive: true, force: true });
  }
}, 600_000);
