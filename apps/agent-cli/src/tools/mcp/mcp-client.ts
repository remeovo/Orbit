import { randomUUID } from "node:crypto";
import { isValidationError, noopObserve } from "@mastra/core/tools";
import { MCPClient } from "@mastra/mcp";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { standardSchemaToJSONSchema } from "@mastra/core/schema";
import { getExecutionContext, recordObservabilityEvent } from "../../observability/runtime.js";
import type { McpServerConfig } from "./mcp-config.js";
import { parseToolsList, parseCallResult } from "./mcp-protocol.js";

/** 适配 MCP 目录、连接生命周期和调用结果。 */
export class McpServerClient {
  private client: MCPClient | undefined;
  private tools: Awaited<ReturnType<MCPClient["listTools"]>> | undefined;
  private archiveClient?: Client;
  private archiveTools?: ReturnType<typeof parseToolsList>;
  private starting: Promise<void> | undefined;

  constructor(private readonly config: McpServerConfig, private readonly singleDispatch = false) {}

  async ensureStarted(): Promise<void> {
    if (this.tools || this.archiveTools) return;
    if (!this.starting)
      this.starting = this.start().finally(() => {
        this.starting = undefined;
      });
    await this.starting;
  }

  private async start() {
    const env = Object.fromEntries(
      Object.entries({ ...process.env, ...this.config.env }).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    );
    if (this.singleDispatch) await this.startArchiveClient(env);
    else await this.startMastraClient(env);
    await recordObservabilityEvent(
      "mcp_lifecycle",
      {
        serverName: this.config.name,
        action: "initialized",
        command: this.config.command,
      },
      getExecutionContext() ?? undefined,
    );
  }

  private async startMastraClient(env: Record<string, string>) {
    const client = new MCPClient({
      id: `orbit-${this.config.name}-${randomUUID()}`,
      timeout: this.config.requestTimeoutMs,
      servers: {
        [this.config.name]: {
          command: this.config.command,
          args: this.config.args,
          env,
          cwd: this.config.cwd,
          timeout: this.config.requestTimeoutMs,
          enableServerLogs: false,
        },
      },
    });
    this.client = client;
    const toolsets = await client.listToolsets();
    const tools = toolsets[this.config.name];
    if (!tools) {
      await this.close("startup_failed");
      throw new Error(`mcp server ${this.config.name} failed to connect; see Mastra error log`);
    }
    this.tools = tools;
  }

  private async startArchiveClient(env: Record<string, string>) {
    // Mastra 的 Tool 包装会在会话过期时自动重发。归档有独立的对账入口，所以使用 SDK 的单次调用。
    const client = new Client({ name: "orbit-workflow-archive", version: "1" });
    const transport = new StdioClientTransport({ command: this.config.command, args: this.config.args,
      cwd: this.config.cwd, env, stderr: "ignore" });
    const options = { timeout: this.config.requestTimeoutMs };
    this.archiveClient = client;
    try {
      await client.connect(transport, { timeout: this.config.startupTimeoutMs ?? options.timeout });
      this.archiveTools = parseToolsList(await client.listTools({}, options));
    } catch (error) {
      if (this.archiveClient === client) this.archiveClient = undefined;
      await transport.close();
      throw error;
    }
  }

  async listTools() {
    await this.ensureStarted();
    if (this.archiveTools) return this.archiveTools;
    return parseToolsList({
      tools: Object.entries(this.tools ?? {}).map(([name, tool]) => ({
        name,
        description: tool.description,
        inputSchema: tool.inputSchema
          ? standardSchemaToJSONSchema(tool.inputSchema)
          : { type: "object", properties: {} },
      })),
    });
  }

  async callTool(remoteName: string, args: Record<string, unknown>, abortSignal?: AbortSignal) {
    await this.ensureStarted();
    if (this.archiveClient) {
      const result = await this.archiveClient.callTool({ name: remoteName, arguments: args }, CallToolResultSchema,
        { timeout: this.config.requestTimeoutMs, signal: abortSignal });
      const parsed = parseCallResult(result);
      return parsed.isError ? { content: parsed.content, isError: true } : parsed;
    }
    const tool = this.tools?.[remoteName];
    if (!tool?.execute) throw new Error(`mcp tool ${remoteName} is unavailable`);
    const result: unknown = await tool.execute(args, { observe: noopObserve, abortSignal });
    if (isValidationError(result)) throw new Error(result.message);
    // Mastra 将 structuredContent 直接返回；旧产品接口继续保留结构化对象。
    if (result && typeof result === "object" && ("content" in result || "isError" in result))
      return parseCallResult(result);
    return { structuredContent: result };
  }

  async close(reason: string): Promise<void> {
    const client = this.client;
    this.client = undefined;
    this.tools = undefined;
    const archive = this.archiveClient;
    this.archiveClient = undefined;
    this.archiveTools = undefined;
    if (client) await client.disconnect();
    else if (archive) await archive.close();
    else return;
    await recordObservabilityEvent(
      "mcp_lifecycle",
      {
        serverName: this.config.name,
        action: "close",
        reason,
      },
      getExecutionContext() ?? undefined,
    );
  }
}
