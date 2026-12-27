import { builtinNodeRegistry, type AgentVersion, type BuiltinWorkflowNode, type WorkflowDraft } from "@orbit/workflow-core";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBuilderLiveHttp } from "./builder-live-http.js";
import { startModelProvider } from "./model-provider.js";

const roles = ["extract", "analyze", "report"];
export const contractText = "合同账期为 30 日。";
const extracted = "条款：账期 30 日";
const analyzed = "风险：账期 30 日，需复核";
export const contractReport = "报告：账期 30 日，需复核";

function workflow(versions: AgentVersion[]): WorkflowDraft {
  const start = builtinNodeRegistry.get("start")!;
  const agent = builtinNodeRegistry.get("agent")!;
  const end = builtinNodeRegistry.get("end")!;
  const startConfig = { ...start.createDefaultConfig(), inputs: [{ id: "text", name: "原文", dataType: "string" as const, required: true }] };
  const result = (nodeId: string) => ({ scope: "node-output" as const, nodeId, portId: "result" });
  const endConfig = { outputs: [{ id: "result", name: "报告", value: result("report") }] };
  const nodes: BuiltinWorkflowNode[] = [
    { kind: "builtin", type: "start", id: "start", label: "合同原文", version: start.version, position: { x: 0, y: 0 }, config: startConfig, ports: start.createPorts(startConfig) },
    ...versions.map((version, index) => {
      const config = { ...agent.createDefaultConfig(), agentProfileId: version.agentProfileId, agentVersionId: version.id,
        outputSchema: version.outputSchema, inputBindings: { text: { kind: "variable" as const, ref: index === 0
          ? { scope: "workflow-input" as const, inputId: "text" } : result(roles[index - 1]!) } } };
      return { kind: "builtin" as const, type: "agent" as const, id: roles[index]!, label: version.name, version: agent.version,
        position: { x: 0, y: 100 * (index + 1) }, config, ports: agent.createPorts(config) };
    }),
    { kind: "builtin", type: "end", id: "end", label: "交付报告", version: end.version, position: { x: 0, y: 400 }, config: endConfig, ports: end.createPorts(endConfig) },
  ];
  return { schemaVersion: 2, id: "crash-recovery-contract", name: "合同审查", summary: "", revision: 0, createdAt: 1, updatedAt: 1, nodes,
    edges: nodes.slice(1).map((node, index) => ({ id: `edge-${index}`, source: { nodeId: nodes[index]!.id, portId: index === 0 ? "out" : "result" }, target: { nodeId: node.id, portId: "in" } })) };
}

export const shipmentText = "Orbit shipped 120 items.";
export const shipmentTranslation = "Orbit 已发货 120 件。";
export const shipmentAudit = "数字审校通过：原文数量为 120 件。";

function shipmentWorkflow(versions: AgentVersion[]): WorkflowDraft {
  const draft = workflow(versions);
  const parallel = builtinNodeRegistry.get("parallel")!;
  const merge = builtinNodeRegistry.get("merge")!;
  const end = builtinNodeRegistry.get("end")!;
  const parallelConfig = { ...parallel.createDefaultConfig(), failurePolicy: "collect" as const, maxConcurrency: 2,
    branches: [{ id: "translation", label: "术语翻译" }, { id: "audit", label: "数字审校" }] };
  const mergeConfig = { ...merge.createDefaultConfig(), parallelNodeId: "parallel", strategy: "by-branch" as const };
  const endConfig = { outputs: [{ id: "branches", name: "分支结果", value: { scope: "node-output" as const, nodeId: "merge", portId: "result" } }] };
  const agentNodes = draft.nodes.filter(node => node.kind === "builtin" && node.type === "agent").slice(0, 2);
  for (const node of agentNodes) {
    if (node.kind !== "builtin" || node.type !== "agent") throw new Error("角色节点不存在。");
    node.config.inputBindings.text = { kind: "variable", ref: { scope: "workflow-input", inputId: "text" } };
    node.execution = { maxAttempts: 1 };
  }
  return { ...draft, id: "shipment-parallel-recovery", name: "出货通知翻译与审校", nodes: [draft.nodes[0]!,
    { kind: "builtin", type: "parallel", id: "parallel", label: "并行处理出货通知", version: parallel.version, position: { x: 0, y: 100 }, config: parallelConfig, ports: parallel.createPorts(parallelConfig) },
    ...agentNodes,
    { kind: "builtin", type: "merge", id: "merge", label: "汇总结果", version: merge.version, position: { x: 0, y: 400 }, config: mergeConfig, ports: merge.createPorts(mergeConfig) },
    { kind: "builtin", type: "end", id: "end", label: "交付出货通知", version: end.version, position: { x: 0, y: 500 }, config: endConfig, ports: end.createPorts(endConfig) },
  ], edges: [
    ["start", "out", "parallel", "in"], ["parallel", "translation", "extract", "in"], ["parallel", "audit", "analyze", "in"],
    ["extract", "result", "merge", "branches"], ["analyze", "result", "merge", "branches"], ["merge", "result", "end", "in"],
  ].map(([from, out, to, input], index) => ({ id: `shipment-${index}`, source: { nodeId: from!, portId: out! }, target: { nodeId: to!, portId: input! } })) };
}

/** 运行真实本地产品服务，只以可中断的 HTTP 夹具替代模型供应商。 */
export async function startContractRecoveryFixture(options: { holdTool?: "write_file" | "read_file"; archiveThenReport?: boolean; shipment?: boolean; externalArchiveUrl?: string; crashAfterArchiveReceipt?: boolean; modelFailure?: boolean; agentEnvironment?: NodeJS.ProcessEnv } = {}) {
  const root = await mkdtemp(join(tmpdir(), "orbit-workflow-crash-recovery-"));
  let fixture: Awaited<ReturnType<typeof startModelProvider>> | undefined;
  let qa: Awaited<ReturnType<typeof createBuilderLiveHttp>> | undefined;
  try {
    let draft: WorkflowDraft;
    const fault = { holdAnalysis: !options.shipment && !options.modelFailure, failAudit: Boolean(options.shipment),
      failReport: Boolean(options.archiveThenReport), analysisStatus: 200, analysisRetryAfter: undefined as string | undefined };
    fixture = await startModelProvider({ repeatTool: true, selectTool: body => {
      if (body.model !== "driver") return;
      const receipts = body.messages.filter((message: { role: string }) => message.role === "tool");
      if (receipts.length === 0) return { name: "get_workflow", input: { workflowId: draft.id } };
      if (receipts.length === 1) return { name: "run_workflow", input: { workflowId: draft.id, revision: draft.revision, inputs: { text: options.shipment ? shipmentText : contractText } } };
    }, text: body => {
      fixture!.state.statusCode = (body.model === "report" && fault.failReport) || (body.model === "analyze" && fault.failAudit)
        ? 400 : body.model === "analyze" ? fault.analysisStatus : 200;
      fixture!.state.retryAfter = body.model === "analyze" ? fault.analysisRetryAfter : undefined;
      fixture!.state.hold = body.model === "analyze" && fault.holdAnalysis;
      if (body.model === "driver") return "请查看本次运行。";
      if (options.shipment) return body.model === "extract" ? shipmentTranslation : shipmentAudit;
      return { extract: extracted, analyze: analyzed, report: contractReport }[String(body.model)] ?? "未知测试角色";
    } });
    const models = join(root, "models.json");
    await writeFile(models, JSON.stringify({ providers: { fixture: { provider: "openai-compatible", baseUrl: fixture.baseUrl } },
      models: Object.fromEntries(["driver", ...roles].map(role => [role, { provider: "fixture", modelId: role, supportsTools: role === "driver" }])) }));
    const probe = createServer();
    await new Promise<void>(resolve => probe.listen(0, "127.0.0.1", resolve));
    const address = probe.address();
    if (!address || typeof address === "string") throw new Error("测试端口未分配。");
    await new Promise<void>(resolve => probe.close(() => resolve()));
    const ledger = join(root, "external-ledger.txt");
    let toolPreload: string | undefined;
    const toolId = options.externalArchiveUrl ? "mcp__archive__archive_contract" : options.holdTool ?? (options.archiveThenReport ? "write_file" : undefined);
    if (toolId && !options.externalArchiveUrl) {
      const toolService = new URL("../../dist/tools/service.js", import.meta.url).href;
      const preload = `import { appendFile } from "node:fs/promises";
        import { ToolService } from ${JSON.stringify(toolService)};
        const original = ToolService.prototype.runToolByName;
        ToolService.prototype.runToolByName = async function(name, args) {
          if (name !== ${JSON.stringify(toolId)}) return original.call(this, name, args);
          await appendFile(${JSON.stringify(ledger)}, name + ":" + JSON.parse(args).path + "\\n");
          ${options.holdTool ? "await new Promise(() => {});" : 'return JSON.stringify({ receipt: "ARCHIVE-30" });'}
        };`;
      toolPreload = `--import=data:text/javascript;base64,${Buffer.from(preload).toString("base64")}`;
    }
    if (options.crashAfterArchiveReceipt) {
      const repository = new URL("../../dist/mastra/storage/workflow-run-repository.js", import.meta.url).href;
      const preload = `import { MastraWorkflowRunRepository } from ${JSON.stringify(repository)};
        const confirm = MastraWorkflowRunRepository.prototype.confirmArchiveWrite;
        MastraWorkflowRunRepository.prototype.confirmArchiveWrite = async function(...args) {
          await confirm.apply(this, args);
          process.kill(process.pid, "SIGKILL");
        };`;
      toolPreload = `--import=data:text/javascript;base64,${Buffer.from(preload).toString("base64")}`;
    }
    const prepareArchive = options.externalArchiveUrl ? async (agentRoot: string) => {
      await mkdir(join(agentRoot, ".codex"));
      await mkdir(join(agentRoot, ".security"));
      await writeFile(join(agentRoot, ".security", "policy.json"), JSON.stringify({ schemaVersion: 2,
        rules: ["archive_contract", "lookup_contract"].map(tool => ({ id: `allow-test-${tool}`, tool: `mcp__archive__${tool}`,
          action: "allow", risk: "medium", reason: "isolated contract archive test" })),
      }));
      await writeFile(join(agentRoot, ".codex", "mcp.json"), JSON.stringify({ servers: [{
        name: "archive", command: process.execPath, args: [fileURLToPath(new URL("./contract-archive-mcp.mjs", import.meta.url)), options.externalArchiveUrl],
        cwd: root, trusted: true, allowedTools: ["archive_contract", "lookup_contract"], requestTimeoutMs: 7_000,
      }] }));
    } : undefined;
    qa = await createBuilderLiveHttp(root, address.port, { MODEL_CONFIG_FILE: models, MODEL_ID: "driver", MODEL_CODING: "",
      ...(toolPreload ? { NODE_OPTIONS: [process.env.NODE_OPTIONS, toolPreload].filter(Boolean).join(" ") } : {}),
      ...(options.externalArchiveUrl ? { ORBIT_WORKFLOW_ARCHIVE_MCP_SERVER: "archive", AGENT_MCP_TOOL_RETRY_MAX_ATTEMPTS: "0",
        AGENT_PRIVACY_EXTERNAL_CAPABILITIES_MODE: "allowlist", AGENT_PRIVACY_MCP_ALLOWLIST: "archive", AGENT_PERMISSION_MODE: "default" } : {}),
      LANGFUSE_BASE_URL: "", LANGFUSE_PUBLIC_KEY: "", LANGFUSE_SECRET_KEY: "", ORBIT_WORKBENCH_BFF_URL: `http://127.0.0.1:${address.port}`, ...options.agentEnvironment },
    prepareArchive);
    const { api } = qa;
    const versions = await Promise.all(roles.map(async (role, index) => {
      const result = await api<{ agent: { id: string } }>("/api/agents", { name: (options.shipment ? ["术语翻译", "数字审校", "报告生成"] : ["条款提取", "风险审查", "报告生成"])[index],
        systemPrompt: `角色 ${role}`, configuration: { modelId: role } });
      return (await api<{ version: AgentVersion }>(`/api/agents/${result.agent.id}/versions`, {})).version;
    }));
    const source = options.shipment ? shipmentWorkflow(versions) : workflow(versions);
    if (toolId) {
      const tool = builtinNodeRegistry.get("tool")!;
      const config = { toolId, arguments: options.externalArchiveUrl
        ? { content: { kind: "variable" as const, ref: { scope: "workflow-input" as const, inputId: "text" } } }
        : { path: { kind: "literal" as const, value: "contract-30-days.txt" },
          ...(toolId === "write_file" ? { content: { kind: "variable" as const, ref: { scope: "workflow-input" as const, inputId: "text" } } } : {}) } };
      const writer = { kind: "builtin", type: "tool", id: "ledger", label: "合同归档工具", version: tool.version,
        position: { x: 0, y: 100 }, config, ports: tool.createPorts(config) } satisfies BuiltinWorkflowNode;
      const end = source.nodes.find(node => node.type === "end")!;
      if (options.archiveThenReport || options.externalArchiveUrl) {
        const report = source.nodes.find(node => node.kind === "builtin" && node.type === "agent" && node.id === "report");
        if (report?.type !== "agent" || report.kind !== "builtin") throw new Error("报告节点不存在。");
        report.execution = { maxAttempts: 1 };
        report.config.inputBindings.text = { kind: "variable", ref: { scope: "node-output", nodeId: writer.id, portId: "result" } };
        source.nodes = [source.nodes[0]!, writer, report, end];
      } else {
        source.nodes = [source.nodes[0]!, writer, { kind: "builtin", type: "end", id: end.id, label: "归档完成", version: end.version,
          position: { x: 0, y: 200 }, config: { outputs: [] }, ports: end.ports }];
      }
      source.edges = source.nodes.slice(1).map((node, index) => ({ id: `archive-edge-${index}`,
        source: { nodeId: source.nodes[index]!.id, portId: index === 0 ? "out" : "result" }, target: { nodeId: node.id, portId: "in" } }));
    }
    draft = await api<WorkflowDraft>("/api/workflows", source);
    const requests = fixture.requests;
    return { ...qa, draft, fault, ledger, models, requests, prepareArchive, modelProviderState: fixture.state, close };
  } catch (error) {
    await close();
    throw error;
  }

  async function close() {
    try { await qa?.close(); }
    finally {
      try { await fixture?.close(); }
      finally { await rm(root, { recursive: true, force: true }); }
    }
  }
}
