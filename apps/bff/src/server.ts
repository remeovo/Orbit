import { WorkflowWorkerQueue } from "./workflow-runs/workflow-worker-queue.js";
import { mountWorkflowWorkerHttp } from "./workflow-runs/workflow-worker-http.js";
import { EvaluationsService } from "./evaluations/evaluations.service.js";
import { WorkflowSchedulesService } from "./workflow-runs/workflow-schedules.service.js";
import { PersonalWorkbench } from "./workbench/personal-workbench.service.js";
import { WorkbenchExecution } from "./workbench/workbench-execution.service.js";
import { WorkbenchOperations } from "./workbench/workbench-operations.service.js";
import { localBuilderBoundary } from "./agent-builder/local-builder-boundary.js";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { WORKFLOW_PAYLOAD_LIMITS } from "@orbit/workflow-core";
import type { Server } from "node:http";
import "reflect-metadata";
import express, { type Express } from "express";
import { AppModule, type AppModuleOptions } from "./app.module.js";
import { applyHeaderSetters, writeJson, markSaasResponse } from "./http/http-utils.js";
import { requestBodyError } from "./http/request-body-error.js";
import { createWorkflowMetricsMiddleware, resolveAgentServiceToken, traceWorkflowRequests } from "@orbit/service-auth";
import { createTenantHttpLimits } from "@orbit/service-auth/http";
import { createIdentityHttp } from "./identity/identity-http.js";
import { resolveIdentityConfig, type IdentityOptions } from "./identity/identity-config.js";
import { WORKBENCH_FILE_LIMITS, workflowWorkerArchiveToolId, type BrowserIdentityConfiguration } from "@orbit/runtime-contracts";
import { ModelInvocationsService } from "./models/model-invocations.service.js";
import { mountModelRuntimeHttp } from "./models/model-runtime-http.js";
import { mountSessionRuntimeHttp } from "./sessions/session-runtime-http.js";
import { OrganizationSessionsService } from "./sessions/organization-sessions.service.js";
import { AgentProxyService } from "./runtime-connection/agent-proxy.service.js";
import { mountServiceProbes } from "./runtime-connection/service-probes-http.js";

export type BffServerOptions = AppModuleOptions & IdentityOptions & {
  /** 嵌入本机宿主时，在产品路由前安装宿主自己的访问边界和静态界面。 */
  configureLocalHttp?: (http: Express) => void;
  /** 桌面宿主等待后台写入与 Nest 存储关闭完成。 */
  onShutdown?: (error?: unknown) => void;
};

/** Create the Web BFF HTTP server backed by the Nest application. */
export async function createBffHttpServer(options: BffServerOptions): Promise<Server> {
  const metrics = createWorkflowMetricsMiddleware();
  const identityConfig = resolveIdentityConfig(options);
  const workerToken = identityConfig.mode === "local" && !options.configureLocalHttp && process.env.ORBIT_WORKFLOW_WORKER_TOKEN !== undefined
    ? resolveAgentServiceToken({ agentServiceToken: process.env.ORBIT_WORKFLOW_WORKER_TOKEN }) : undefined;
  if (identityConfig.mode === "saas") resolveAgentServiceToken(options);
  if (identityConfig.mode === "saas" && options.configureLocalHttp) throw new Error("Local HTTP configuration requires BFF_MODE=local");
  const saas = identityConfig.mode === "saas" ? createIdentityHttp(identityConfig) : undefined;
  const organizationCsvEnabled = identityConfig.mode === "saas" && identityConfig.organizationSpaceAccess === "restricted" && identityConfig.modelAccess === "restricted";
  const organizationWorkflowsEnabled = identityConfig.mode === "saas" && identityConfig.organizationSpaceAccess === "restricted" && identityConfig.workflowAccess === "restricted";
  const organizationWorkbenchEnabled = organizationCsvEnabled || organizationWorkflowsEnabled;
  const traffic = saas ? createTenantHttpLimits() : undefined;
  try {
    const app = await NestFactory.create<NestExpressApplication>(AppModule.register({ ...options, requireTenantContext: !!saas, workflowWorkerEnabled: Boolean(workerToken),
      workflowWorkerArchiveToolId: workerToken ? workflowWorkerArchiveToolId(process.env.ORBIT_WORKFLOW_WORKER_ARCHIVE_MCP_SERVER) : undefined,
      personalAccessEnabled: identityConfig.mode === "saas" && identityConfig.personalAccess === "restricted",
      organizationSpaceMembership: saas && identityConfig.mode === "saas" && identityConfig.organizationSpaceAccess === "restricted"
        ? saas.store.hasActiveOrganizationMember.bind(saas.store) : undefined,
      organizationWorkbenchSession: saas && organizationWorkbenchEnabled ? () => {
        const snapshot = saas.store.currentRequestSession();
        if (!snapshot) return undefined;
        return () => {
          try { return saas.store.isCurrent(snapshot); }
          catch { return false; }
        };
      } : undefined,
      organizationSpaceCsvEnabled: organizationCsvEnabled,
      organizationSpaceWorkflowsEnabled: organizationWorkflowsEnabled,
      organizationSkillsEnabled: identityConfig.mode === "saas" && identityConfig.skillAccess === "restricted",
      organizationChatEnabled: identityConfig.mode === "saas" && identityConfig.chatAccess === "restricted" }), { logger: ["error"] });
    // 公开最小能力，让 Web 在装配业务模块前决定登录与受限入口；不泄露 IdP 配置。
    const expressApp: Express = app.getHttpAdapter().getInstance();
    if (workerToken) mountWorkflowWorkerHttp(expressApp, app.get(WorkflowWorkerQueue), workerToken);
    options.configureLocalHttp?.(expressApp);
    app.use(metrics);
    app.use(traceWorkflowRequests("bff"));
    mountServiceProbes(expressApp, {
      agentProxy: app.get(AgentProxyService),
      saas: !!saas,
      agentRequired: identityConfig.mode === "local" || identityConfig.workflowAccess === "restricted" || identityConfig.personalAccess === "restricted",
    });
    if (identityConfig.mode === "saas" && (identityConfig.modelAccess === "restricted" || identityConfig.personalAccess === "restricted")) {
      const token = resolveAgentServiceToken(options);
      if (!token) throw new Error("Model runtime requires service credentials");
      mountModelRuntimeHttp(expressApp, app.get(ModelInvocationsService), token);
      if (identityConfig.chatAccess === "restricted") mountSessionRuntimeHttp(expressApp, app.get(OrganizationSessionsService), token);
    }
    expressApp.get("/api/auth/config", (_req, res) => {
      if (saas) markSaasResponse(res);
      const config: BrowserIdentityConfiguration = { mode: identityConfig.mode,
        workflowAccess: identityConfig.mode === "saas" ? identityConfig.workflowAccess : "disabled",
        ...(identityConfig.mode === "saas" && identityConfig.personalAccess === "restricted" ? { personalAccess: "restricted" as const } : {}),
        ...(organizationCsvEnabled ? { organizationSpaceRunAccess: "restricted" as const } : {}),
        ...(identityConfig.mode === "saas" && identityConfig.chatAccess === "restricted" ? { chatAccess: "restricted" as const } : {}),
        ...(identityConfig.mode === "saas" && identityConfig.organizationSpaceAccess === "restricted" ? { organizationSpaceAccess: "restricted" as const } : {}),
        ...(identityConfig.mode === "saas" && identityConfig.skillAccess === "restricted" ? { skillAccess: "restricted" as const } : {}) };
      writeJson(res, 200, { ok: true, ...config });
    });
    if (saas) {
      app.use(saas.headers);
      app.use(saas.oidc);
      app.use(saas.boundary);
      app.use(traffic!.middleware);
    } else {
      app.use("/api/agent-builder", localBuilderBoundary);
      app.use("/api/local-agent-spaces", localBuilderBoundary);
      app.use("/api/agent-spaces", localBuilderBoundary);
      app.use("/api/workbench", localBuilderBoundary);
      app.use("/api/search", localBuilderBoundary);
      app.use("/api/workflow-schedules", localBuilderBoundary);
      app.use("/api/workflows/:id/regression", localBuilderBoundary);
      app.use("/api/workflow-runs/:id/recover", localBuilderBoundary);
      app.use("/api/evaluations", localBuilderBoundary);
      expressApp.post("/api/workbench/sessions/:id/files", express.raw({ type: "application/octet-stream", limit: WORKBENCH_FILE_LIMITS.maxBytes, inflate: false }));

      app.use((_req: unknown, res: { setHeader(name: string, value: string): void }, next: () => void) => {
        applyHeaderSetters(res);
        next();
      });
      app.enableCors({
        origin: "*",
        methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allowedHeaders: ["Content-Type", "Last-Event-ID"],
      });
    }
    // 使用框架解析器限制实际流入的字节数，覆盖 chunked 请求；不接受压缩请求体。
    app.useBodyParser("json", { limit: WORKFLOW_PAYLOAD_LIMITS.commandBytes, inflate: false });
    app.use(requestBodyError);
    await app.init();
    if (saas) app.use(saas.errorHandler);
    const server = app.getHttpServer() as Server;
    server.once("close", () => {
      void (async () => {
        // 已接收的主回合和工具副作用先收敛，再让 Nest 关闭共享存储。
        if (!saas) {
          await app.get(EvaluationsService).onModuleDestroy();
          await app.get(WorkflowSchedulesService).onModuleDestroy();
          await app.get(WorkbenchExecution).onModuleDestroy();
          await app.get(WorkbenchOperations).drain();
        }
        if (organizationWorkbenchEnabled || identityConfig.mode === "saas" && identityConfig.personalAccess === "restricted") await app.get(PersonalWorkbench).shutdown();
        await app.close();
      })().finally(() => { saas?.store.close(); traffic?.close(); }).then(
        () => options.onShutdown?.(),
        error => { console.error("BFF shutdown failed", error); options.onShutdown?.(error); },
      );
    });
    return server;
  } catch (error) {
    saas?.store.close();
    traffic?.close();
    throw error;
  }
}
