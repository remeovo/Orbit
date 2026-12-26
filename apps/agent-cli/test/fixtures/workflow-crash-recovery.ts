import { builtinNodeRegistry, type AgentVersion, type BuiltinWorkflowNode, type WorkflowDraft } from "@orbit/workflow-core";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

/** 运行真实本地产品服务，只以可中断的 HTTP 夹具替代模型供应商。 */
export async function startContractRecoveryFixture(options: { holdTool?: "write_file" | "read_file"; archiveThenReport?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), "orbit-workflow-crash-recovery-"));
  let fixture: Awaited<ReturnType<typeof startModelProvider>> | undefined;
  let qa: Awaited<ReturnType<typeof createBuilderLiveHttp>> | undefined;
  try {
    let draft: WorkflowDraft;
    const fault = { holdAnalysis: true, failReport: Boolean(options.archiveThenReport) };
    fixture = await startModelProvider({ repeatTool: true, selectTool: body => {
      if (body.model !== "driver") return;
      const receipts = body.messages.filter((message: { role: string }) => message.role === "tool");
      if (receipts.length === 0) return { name: "get_workflow", input: { workflowId: draft.id } };
      if (receipts.length === 1) return { name: "run_workflow", input: { workflowId: draft.id, revision: draft.revision, inputs: { text: contractText } } };
    }, text: body => {
      fixture!.state.statusCode = body.model === "report" && fault.failReport ? 400 : 200;
      fixture!.state.hold = body.model === "analyze" && fault.holdAnalysis;
      if (body.model === "driver") return "请查看合同审查运行。";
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
    const toolId = options.holdTool ?? (options.archiveThenReport ? "write_file" : undefined);
    if (toolId) {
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
    qa = await createBuilderLiveHttp(root, address.port, { MODEL_CONFIG_FILE: models, MODEL_ID: "driver", MODEL_CODING: "",
      ...(toolPreload ? { NODE_OPTIONS: [process.env.NODE_OPTIONS, toolPreload].filter(Boolean).join(" ") } : {}),
      LANGFUSE_BASE_URL: "", LANGFUSE_PUBLIC_KEY: "", LANGFUSE_SECRET_KEY: "", ORBIT_WORKBENCH_BFF_URL: `http://127.0.0.1:${address.port}` });
    const { api } = qa;
    const versions = await Promise.all(roles.map(async (role, index) => {
      const result = await api<{ agent: { id: string } }>("/api/agents", { name: ["条款提取", "风险审查", "报告生成"][index],
        systemPrompt: `角色 ${role}`, configuration: { modelId: role } });
      return (await api<{ version: AgentVersion }>(`/api/agents/${result.agent.id}/versions`, {})).version;
    }));
    const source = workflow(versions);
    if (toolId) {
      const tool = builtinNodeRegistry.get("tool")!;
      const config = { toolId, arguments: {
        path: { kind: "literal" as const, value: "contract-30-days.txt" },
        ...(toolId === "write_file" ? { content: { kind: "literal" as const, value: contractText } } : {}),
      } };
      const writer = { kind: "builtin", type: "tool", id: "ledger", label: "合同归档工具", version: tool.version,
        position: { x: 0, y: 100 }, config, ports: tool.createPorts(config) } satisfies BuiltinWorkflowNode;
      const end = source.nodes.find(node => node.type === "end")!;
      if (options.archiveThenReport) {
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
    return { ...qa, draft, fault, ledger, requests, close };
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
