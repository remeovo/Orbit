import { WORKFLOW_WORKER_API, WORKFLOW_WORKER_CHECKPOINT_VERSION } from "@orbit/runtime-contracts";
import { matchesAgentServiceToken } from "@orbit/service-auth";
import { WorkflowResourceLimitError, WORKFLOW_OUTPUT_LIMITS } from "@orbit/workflow-core";
import { Router, json, type Express, type Response } from "express";
import { requestBodyError } from "../http/request-body-error.js";
import { errorPayload } from "../http/http-utils.js";
import { WorkflowRunControlError } from "./workflow-runs.errors.js";
import type { WorkflowWorkerQueue } from "./workflow-worker-queue.js";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

/** 专用 Worker 凭据允许领取和回执，不授予模型配置或产品管理权限。 */
export function mountWorkflowWorkerHttp(app: Express, queue: WorkflowWorkerQueue, token: string) {
  const router = Router();
  router.use((req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    const headers = req.headersDistinct.authorization;
    if (headers?.length !== 1 || !matchesAgentServiceToken(headers[0], token)) {
      res.status(401).json(errorPayload("WORKFLOW_WORKER_AUTH_REQUIRED", "Trusted Workflow worker credentials are required"));
      return;
    }
    next();
  });
  router.use(json({ limit: WORKFLOW_OUTPUT_LIMITS.snapshotBytes + 1024, inflate: false }));
  const respond = (res: Response, action: () => unknown) => {
    try { res.json({ data: action() }); }
    catch (error) {
      if (error instanceof WorkflowRunControlError || error instanceof WorkflowResourceLimitError) {
        res.status(error.statusCode).json(errorPayload(error.code, error.message));
        return;
      }
      console.error("Workflow worker control failed", error instanceof Error ? error.name : "Unknown failure");
      res.status(503).json(errorPayload("WORKFLOW_WORKER_UNAVAILABLE", "Workflow worker control is unavailable"));
    }
  };
  router.post("/claim", (req, res) => respond(res, () => queue.claim(Date.now(), req.body?.checkpointVersion === WORKFLOW_WORKER_CHECKPOINT_VERSION,
    typeof req.body?.archiveToolId === "string" ? req.body.archiveToolId : undefined)));
  router.post("/:runId/:action", (req, res) => respond(res, () => {
    const { runId, action } = req.params;
    const { attemptId, snapshot, checkpoint, intent, archiveResult } = req.body ?? {};
    if (!uuid.test(runId) || typeof attemptId !== "string" || !uuid.test(attemptId) || !["renew", "finish", "checkpoint", "archive-intent", "archive-receipt"].includes(action)) {
      throw new WorkflowRunControlError(400, "WORKFLOW_WORKER_REQUEST_INVALID", "Worker 请求缺少有效的运行和尝试 ID。");
    }
    const accepted = action === "archive-intent" ? queue.beginArchive(runId, attemptId, intent)
      : action === "archive-receipt" ? queue.confirmArchive(runId, attemptId, archiveResult)
        : action === "checkpoint" ? queue.saveCheckpoint(runId, attemptId, checkpoint)
          : action === "renew" ? queue.renew(runId, attemptId) : queue.finish(runId, attemptId, snapshot);
    if (!accepted) throw new WorkflowRunControlError(409, "WORKFLOW_WORKER_LEASE_LOST", "Worker 租约已过期或失效。");
    return accepted;
  }));
  router.use(requestBodyError);
  app.use(WORKFLOW_WORKER_API, router);
}
