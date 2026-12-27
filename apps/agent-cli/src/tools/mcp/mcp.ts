import * as process from "node:process";
import type { ChatCompletionTool } from "openai/resources/chat/completions";
import { loadMcpServerConfigs } from "./mcp-config.js";
import type { McpBoundCall, McpToolRegistration } from "./mcp-protocol.js";
import { McpRegistry, type McpRegistryServerStatus } from "./mcp-registry.js";

let ACTIVE_REGISTRY: { key: string; registry: McpRegistry } | null = null;

async function getRegistry(): Promise<McpRegistry> {
  const servers = await loadMcpServerConfigs();
  const archiveServer = process.env.ORBIT_WORKFLOW_ARCHIVE_MCP_SERVER?.trim();
  const key = JSON.stringify({
    archiveServer,
    cwd: process.cwd(),
    servers: servers.map((server) => ({
      name: server.name,
      trusted: server.trusted,
      command: server.command,
      args: server.args,
      env: server.env,
      cwd: server.cwd,
      requestTimeoutMs: server.requestTimeoutMs,
      allowedTools: server.allowedTools,
      disabledTools: server.disabledTools,
      maxConcurrentCalls: server.maxConcurrentCalls,
    })),
  });
  if (ACTIVE_REGISTRY?.key === key) {
    return ACTIVE_REGISTRY.registry;
  }
  if (ACTIVE_REGISTRY) {
    await ACTIVE_REGISTRY.registry.close();
  }
  const registry = new McpRegistry(servers, archiveServer);
  ACTIVE_REGISTRY = { key, registry };
  return registry;
}

export async function listMcpTools(): Promise<ChatCompletionTool[]> {
  return (await getRegistry()).listTools();
}

export async function listMcpToolRegistrations(): Promise<McpToolRegistration[]> {
  return (await getRegistry()).listRegistrations();
}

/** 解析外部归档工具对及其当前服务器绑定。 */
export async function getMcpArchiveBinding(serverName: string, writeId: string, lookupId: string) {
  return (await getRegistry()).archiveBinding(serverName, writeId, lookupId);
}

export async function runMcpToolByName(name: string, args: Record<string, unknown>, ...binding: [expected?: McpBoundCall]): Promise<string | null> {
  return (await getRegistry()).run(name, args, ...binding);
}

export async function getMcpRegistryStatus(): Promise<McpRegistryServerStatus[]> {
  const registry = await getRegistry();
  await registry.listRegistrations();
  return registry.getStatus();
}

export async function resetMcpRegistryAuthFailures(): Promise<{ cleared: number }> {
  return (await getRegistry()).resetAuthFailures();
}

/** 停机时关闭 MCP 子进程并释放注册缓存。 */
export async function closeMcpRegistry(): Promise<void> {
  const current = ACTIVE_REGISTRY;
  ACTIVE_REGISTRY = null;
  await current?.registry.close();
}

export { closeMcpRegistry as resetMcpRegistryForTest };
