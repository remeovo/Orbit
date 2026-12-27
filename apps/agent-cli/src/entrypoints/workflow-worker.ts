import process from "node:process";
import { resolveAgentServiceToken } from "@orbit/service-auth";
import { createAgentAppRuntime } from "../bootstrap/app-runtime.js";
import { createMastraAgentService } from "../bootstrap/mastra-service.js";
import { getDefaultModel } from "../config/config.js";
import { AgentHost } from "../host/agent-host.js";
import { shutdownMastraRuntime } from "../mastra/instance/factory.js";
import { acquireRuntimeDirectoryLock } from "../mastra/storage/runtime-directory-lock.js";
import { WorkflowWorker } from "../services/workflow-worker.js";

async function main() {
  const baseUrl = process.env.ORBIT_WORKFLOW_WORKER_URL;
  const token = process.env.ORBIT_WORKFLOW_WORKER_TOKEN;
  if (!baseUrl || !token) throw new Error("ORBIT_WORKFLOW_WORKER_URL and ORBIT_WORKFLOW_WORKER_TOKEN are required");
  const serviceToken = resolveAgentServiceToken({ agentServiceToken: token })!;
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const release = await acquireRuntimeDirectoryLock();
  try {
    const host = new AgentHost();
    await host.initialize();
    const service = await createMastraAgentService(createAgentAppRuntime({ model: getDefaultModel() }), host);
    await new WorkflowWorker(service.workflowRuntime, baseUrl, serviceToken).run(controller.signal);
  } finally {
    await shutdownMastraRuntime();
    release();
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
