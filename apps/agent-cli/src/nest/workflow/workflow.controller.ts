import { Body, Controller, Get, Headers, Inject, Param, Post, Query, Req, Res } from "@nestjs/common";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  RuntimePortError,
  type ResumeWorkflowRunCommand,
  type StartWorkflowRunCommand,
  type WorkflowRuntimePort,
} from "@orbit/runtime-contracts";
import { isTerminalWorkflowRunStatus, WorkflowResourceLimitError } from "@orbit/workflow-core";
import { parseWorkflowEventCursor, writeJson, writeSseEvent } from "../http.js";
import { WORKFLOW_RUNTIME_PORT } from "../tokens.js";
import { OrbitShutdownService } from "../orbit-shutdown.service.js";
import { currentServiceTenant, serviceTenantOwner } from "@orbit/service-auth";
import { TenantQuotaError } from "@orbit/service-auth";

type StartWorkflowRequest = {
  run_id?: unknown;
  workflow: unknown;
  workflow_dependencies?: unknown[];
  agent_dependencies?: unknown[];
  evaluation_tool_fixtures?: StartWorkflowRunCommand["evaluationToolFixtures"];
  evaluation_follow_ups?: StartWorkflowRunCommand["evaluationFollowUps"];
  approval_policy_ids?: string[];
  required_runtime_capabilities?: string[];
  mode: StartWorkflowRunCommand["mode"];
  inputs?: Record<string, unknown>;
  target_node_id?: string;
  node_inputs?: Record<string, unknown>;
};

type ResumeWorkflowRequest = {
  step_id?: string;
  resume_data?: Record<string, unknown>;
  for_each_index?: number;
  interrupt?: {
    interrupt_id?: string;
    action?: "approve" | "reject";
    idempotency_key?: string;
  };
};

@Controller("workflow-runs")
export class WorkflowController {
  constructor(
    @Inject(WORKFLOW_RUNTIME_PORT) private readonly runtime: WorkflowRuntimePort,
    @Inject(OrbitShutdownService) private readonly shutdown: OrbitShutdownService,
  ) {}

  @Post()
  async start(@Body() input: StartWorkflowRequest, @Res() res: ServerResponse): Promise<void> {
    try {
      const tenant = currentServiceTenant();
      if (input.run_id !== undefined && (typeof input.run_id !== "string"
        || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(input.run_id))) {
        writeJson(res, 400, { ok: false, error: { code: "WORKFLOW_RUN_INVALID", message: "run_id 无效。" } });
        return;
      }
      const run = await this.runtime.start({
        ...(typeof input.run_id === "string" ? { runId: input.run_id } : {}),
        // 不接受请求体伪造 owner；服务身份由 HTTP 鉴权边界建立。
        requestContext: tenant
          ? { ownerId: serviceTenantOwner(tenant), tenantId: tenant.tenantId }
          : { ownerId: "local-owner" },
        workflow: input.workflow as StartWorkflowRunCommand["workflow"],
        workflowDependencies: input.workflow_dependencies as StartWorkflowRunCommand["workflowDependencies"],
        agentDependencies: input.agent_dependencies as StartWorkflowRunCommand["agentDependencies"],
        evaluationToolFixtures: input.evaluation_tool_fixtures,
        evaluationFollowUps: input.evaluation_follow_ups,
        approvalPolicyIds: input.approval_policy_ids,
        requiredRuntimeCapabilities: input.required_runtime_capabilities,
        mode: input.mode,
        inputs: input.inputs,
        targetNodeId: input.target_node_id,
        nodeInputs: input.node_inputs,
      });
      writeJson(res, 201, { ok: true, run });
    } catch (error) {
      if (writeDrainingResponse(res, error)) return;
      if (error instanceof TenantQuotaError) res.setHeader("Retry-After", error.retryAfterSeconds);
      writeJson(res, error instanceof WorkflowResourceLimitError || error instanceof TenantQuotaError ? error.statusCode : 400, {
        ok: false,
        error: {
          code: error instanceof WorkflowResourceLimitError || error instanceof TenantQuotaError ? error.code
            : error instanceof RuntimePortError && error.code === "RUNTIME_INPUT_INVALID" ? "WORKFLOW_RUN_INPUT_INVALID" : "WORKFLOW_RUN_INVALID",
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  @Get(":runId")
  async get(@Param("runId") runId: string, @Res() res: ServerResponse): Promise<void> {
    const run = await this.runtime.get(runId);
    writeJson(res, run ? 200 : 404, run
      ? { ok: true, run }
      : { ok: false, error: { code: "WORKFLOW_RUN_NOT_FOUND", message: `运行 ${runId} 不存在。` } });
  }

  @Post(":runId/cancel")
  async cancel(@Param("runId") runId: string, @Res() res: ServerResponse): Promise<void> {
    const run = await this.runtime.get(runId);
    if (!run) {
      writeJson(res, 404, {
        ok: false,
        error: { code: "WORKFLOW_RUN_NOT_FOUND", message: `运行 ${runId} 不存在。` },
      });
      return;
    }
    if (isTerminalWorkflowRunStatus(run.status)) {
      if (run.status === "cancelled" && currentServiceTenant()) {
        writeJson(res, 202, { ok: true, run });
        return;
      }
      writeJson(res, 409, {
        ok: false,
        error: { code: "WORKFLOW_RUN_TERMINAL", message: `运行已进入终态 ${run.status}。` },
        run,
      });
      return;
    }
    try {
      const cancelled = await this.runtime.cancel({ runId });
      writeJson(res, 202, { ok: true, run: cancelled });
    } catch (error) {
      if (writeDrainingResponse(res, error)) return;
      const terminal = error instanceof RuntimePortError && error.code === "RUNTIME_TERMINAL_CONFLICT";
      writeJson(res, terminal ? 409 : 400, {
        ok: false,
        error: {
          code: terminal ? "WORKFLOW_RUN_TERMINAL" : "WORKFLOW_RUN_CANCEL_FAILED",
          message: error instanceof Error ? error.message : String(error),
        },
        run,
      });
    }
  }

  @Get(":runId/events")
  async events(
    @Param("runId") runId: string,
    @Query("since_id") sinceId: string | undefined,
    @Headers("last-event-id") lastEventId: string | undefined,
    @Req() req: IncomingMessage,
    @Res() res: ServerResponse,
  ): Promise<void> {
    const run = await this.runtime.get(runId);
    if (!run) {
      writeJson(res, 404, {
        ok: false,
        error: { code: "WORKFLOW_RUN_NOT_FOUND", message: `运行 ${runId} 不存在。` },
      });
      return;
    }
    let cursor: number;
    try {
      cursor = parseWorkflowEventCursor(lastEventId ?? sinceId);
    } catch (error) {
      writeJson(res, 400, {
        ok: false,
        error: { code: "INVALID_CURSOR", message: error instanceof Error ? error.message : String(error) },
      });
      return;
    }
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();
    const unregisterSse = this.shutdown.registerSseClient(res);
    const subscription = new AbortController();
    const iterator = this.runtime.events({ runId, sinceId: cursor, signal: subscription.signal })[Symbol.asyncIterator]();
    let connectionClosed = false;
    let markClosed!: () => void;
    const closed = new Promise<"closed">((resolve) => {
      markClosed = () => {
        connectionClosed = true;
        subscription.abort();
        resolve("closed");
      };
      res.once("close", markClosed);
    });
    try {
      while (!connectionClosed) {
        const next = await Promise.race([iterator.next(), closed]);
        if (next === "closed" || next.done) break;
        const event = next.value;
        writeSseEvent(res, { id: event.id, event: event.type, data: event });
        if (event.type === "run.status" && isTerminalWorkflowRunStatus(event.status)) break;
      }
    } finally {
      subscription.abort();
      await iterator.return?.();
      res.off("close", markClosed);
      unregisterSse();
    }
    if (!connectionClosed) res.end();
  }

  @Post(":runId/recover")
  async recover(@Param("runId") runId: string, @Body() input: { recovery_id?: unknown }, @Res() res: ServerResponse): Promise<void> {
    const recoveryId = input?.recovery_id;
    if (typeof recoveryId !== "string" || recoveryId.length !== 36) {
      writeJson(res, 400, { ok: false, error: { code: "WORKFLOW_RUN_INVALID", message: "恢复请求 ID 无效。" } });
      return;
    }
    if (!this.runtime.recover) {
      writeJson(res, 404, { ok: false, error: { code: "WORKFLOW_RUN_RECOVERY_UNAVAILABLE", message: "此 Runtime 不支持故障恢复。" } });
      return;
    }
    try {
      const run = await this.runtime.recover({ runId, recoveryId });
      writeJson(res, 202, { ok: true, run });
    } catch (error) {
      if (writeDrainingResponse(res, error)) return;
      const missing = error instanceof RuntimePortError && error.code === "RUNTIME_NOT_FOUND";
      const conflict = error instanceof RuntimePortError && error.code === "RUNTIME_TERMINAL_CONFLICT";
      const checkpointMissing = conflict && error.details.reason === "checkpoint";
      const retryTooEarly = conflict && error.details.reason === "model-retry-cooldown";
      writeJson(res, missing ? 404 : conflict ? 409 : 500, { ok: false, error: {
        code: missing ? "WORKFLOW_RUN_NOT_FOUND" : checkpointMissing ? "WORKFLOW_RUN_CHECKPOINT_UNAVAILABLE"
          : retryTooEarly ? "WORKFLOW_MODEL_RETRY_TOO_EARLY" : conflict ? "WORKFLOW_RUN_RECOVERY_UNAVAILABLE" : "WORKFLOW_RUN_RECOVERY_FAILED",
        message: error instanceof Error ? error.message : String(error),
      } });
    }
  }

  @Post(":runId/resume")
  async resume(
    @Param("runId") runId: string,
    @Body() input: ResumeWorkflowRequest,
    @Res() res: ServerResponse,
  ): Promise<void> {
    try {
      const interrupt = input.interrupt;
      const run = await this.runtime.resume({
        runId,
        stepId: input.step_id,
        resumeData: input.resume_data ?? {},
        forEachIndex: input.for_each_index,
        ...(interrupt ? {
          interrupt: {
            interruptId: String(interrupt.interrupt_id ?? ""),
            action: interrupt.action as NonNullable<ResumeWorkflowRunCommand["interrupt"]>["action"],
            idempotencyKey: String(interrupt.idempotency_key ?? ""),
          },
        } : {}),
      });
      writeJson(res, 200, { ok: true, run });
    } catch (error) {
      if (writeDrainingResponse(res, error)) return;
      const conflict = error instanceof RuntimePortError
        && (error.code === "RUNTIME_TERMINAL_CONFLICT" || error.code === "RUNTIME_OWNERSHIP_CONFLICT");
      const missing = error instanceof RuntimePortError && error.code === "RUNTIME_NOT_FOUND";
      writeJson(res, error instanceof WorkflowResourceLimitError ? error.statusCode : missing ? 404 : conflict ? 409 : 400, {
        ok: false,
        error: {
          code: error instanceof WorkflowResourceLimitError ? error.code : missing ? "WORKFLOW_RUN_NOT_FOUND" : conflict ? "WORKFLOW_RUN_RESUME_CONFLICT" : "WORKFLOW_RUN_RESUME_FAILED",
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }
}

function writeDrainingResponse(res: ServerResponse, error: unknown): boolean {
  if (!(error instanceof RuntimePortError) || error.code !== "RUNTIME_DRAINING") return false;
  res.setHeader("Retry-After", "3");
  writeJson(res, 503, { ok: false, error: { code: "WORKFLOW_RUNTIME_DRAINING", message: error.message } });
  return true;
}
