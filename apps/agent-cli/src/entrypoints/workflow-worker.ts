import { workflowWorkerArchiveToolId } from "@orbit/runtime-contracts";
import process from "node:process";
import { resolveAgentServiceToken } from "@orbit/service-auth";
import { createAgentAppRuntime } from "../bootstrap/app-runtime.js";
import { createMastraAgentService } from "../bootstrap/mastra-service.js";
import { getDefaultModel } from "../config/config.js";
import { AgentHost } from "../host/agent-host.js";
import { shutdownMastraRuntime } from "../mastra/instance/factory.js";
import { acquireRuntimeDirectoryLock } from "../mastra/storage/runtime-directory-lock.js";
import { closeMcpRegistry } from "../tools/mcp/mcp.js";
import { WorkflowWorker } from "../services/workflow-worker.js";

async function main() {
  const baseUrl = process.env.ORBIT_WORKFLOW_WORKER_URL;
  const token = process.env.ORBIT_WORKFLOW_WORKER_TOKEN;
  if (!baseUrl || !token) throw new Error("ORBIT_WORKFLOW_WORKER_URL and ORBIT_WORKFLOW_WORKER_TOKEN are required");
  const serviceToken = resolveAgentServiceToken({ agentServiceToken: token })!;
  const archiveServer = process.env.ORBIT_WORKFLOW_WORKER_ARCHIVE_MCP_SERVER;
  const archiveToolId = workflowWorkerArchiveToolId(archiveServer);
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const release = await acquireRuntimeDirectoryLock();
  try {
    const host = new AgentHost();
    await host.initialize();
    const service = await createMastraAgentService(createAgentAppRuntime({ model: getDefaultModel() }), host, { leasedArchiveServer: archiveServer });
    await new WorkflowWorker(service.workflowRuntime, baseUrl, serviceToken, archiveToolId).run(controller.signal);
  } finally {
    try { await closeMcpRegistry(); }
    finally {
      try { await shutdownMastraRuntime(); }
      finally {
        release();
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
      }
    }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
