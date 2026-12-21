import type { Express } from "express";
import type { AgentSpaceExecutionService } from "../services/agent-space/agent-space-execution.js";

/** 仅由先完成服务鉴权和租户上下文校验的内部路由调用。 */
export function mountAgentSpaceHttp(app: Express, execution: AgentSpaceExecutionService) {
  app.post(["/agent-space/run", "/agent-space/chat"], async (req, res) => {
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    try {
      const data = await (req.path === "/agent-space/chat"
        ? execution.chat(req.body, controller.signal) : execution.run(req.body, controller.signal));
      if (!res.destroyed) res.json({ data });
    } catch (error) {
      const modelCode = error && typeof error === "object" && "code" in error ? error.code : undefined;
      const message = typeof modelCode === "string" ? modelCode : error instanceof Error ? error.message : "";
      const code = /^(MODEL|SPACE)_[A-Z_]+$/.test(message) ? message : "SPACE_RUN_FAILED";
      if (!res.destroyed) res.status(422).json({ error: { code } });
    }
  });
}
