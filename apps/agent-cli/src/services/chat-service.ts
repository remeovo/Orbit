import type {
  AgentRunResult,
  AgentRuntimePort,
  GenerateAgentCommand,
  RuntimeGateway,
} from "@orbit/runtime-contracts";
import { recordAuditEvent } from "../audit/runtime.js";
import type { AgentHost } from "../host/agent-host.js";
import type { AgentHostEvent } from "../host/events.js";
import type { ToolServiceLike } from "../tools/service.js";
import {
  normalizeAgentRuntimeContext,
  summarizeSession,
} from "../service-api/sessions.js";

/** 聊天请求，供 HTTP 适配与进程内调用复用。 */
export type ChatRequest = {
  session_id?: string;
  message?: string;
  agent?: unknown;
  include_scheduled_notifications?: boolean;
};

/** 流式聊天的文本增量回调。 */
export type ChatCallbacks = {
  onAssistantDelta?: (delta: string) => void | Promise<void>;
};

/** 管理聊天会话与执行生命周期；模型推理和 Memory 委托给运行端口。 */
export class ChatService {
  constructor(
    private readonly host: Pick<
      AgentHost,
      "createSession" | "createSessionSync" | "persistSession" | "acquireSession" | "releaseSession" | "emitEvent"
    >,
    private readonly tools: Pick<ToolServiceLike, "listToolRegistrations">,
    private readonly runtime: Pick<RuntimeGateway, "agent" | "memory">,
  ) {}

  createSession(agent?: unknown) {
    return this.host.createSession(normalizeAgentRuntimeContext(agent));
  }

  async chat(
    input: ChatRequest,
    callbacks: ChatCallbacks = {},
    agentRuntime: AgentRuntimePort = this.runtime.agent,
  ): Promise<Record<string, unknown>> {
    const prompt = String(input.message ?? "").trim();
    if (!prompt) {
      return {
        ok: false,
        error: {
          code: "INVALID_REQUEST",
          message: "message is required",
        },
      };
    }

    const agent = normalizeAgentRuntimeContext(input.agent);
    const sessionId = input.session_id ? String(input.session_id) : this.host.createSessionSync(agent).id;
    const session = await this.host.acquireSession(sessionId);
    if (!session) {
      return {
        ok: false,
        error: {
          code: "SESSION_NOT_FOUND",
          message: `session not found: ${sessionId}`,
        },
      };
    }
    if (session === "busy") {
      return {
        ok: false,
        error: {
          code: "SESSION_BUSY",
          message: `session is busy: ${sessionId}`,
        },
      };
    }
    let terminalEvent: Pick<AgentHostEvent, "type" | "payload"> | undefined;
    try {
      if (agent) {
        session.agent = agent;
      }
      const ownerId = session.memoryBinding?.ownerId ?? "local-owner";
      const resourceId = session.memoryBinding?.resourceId ?? `session:${session.id}`;
      const threadId = session.memoryBinding?.threadId ?? session.id;
      session.memoryBinding ??= {
        ownerId,
        resourceId,
        metadata: { source: "agent-session" },
      };
      await this.runtime.memory.createThread({
        id: threadId,
        ownerId,
        resourceId,
        metadata: { source: "agent-session" },
      });
      const allowedToolIds = (await this.tools.listToolRegistrations()).map((tool) => tool.name);
      const command: GenerateAgentCommand = {
        agentId: session.agent?.id ?? "orbit-agent",
        agentVersion:
          session.agent?.skills
            .map((skill) => skill.version)
            .filter(Boolean)
            .join(",") || "default",
        sessionId: session.id,
        resourceId,
        threadId,
        messages: [{ role: "user", content: prompt }],
        requestContext: {
          ownerId,
          resourceId,
          threadId,
          includeScheduledNotifications: input.include_scheduled_notifications === true,
        },
        runtimeBinding: session.runtimeBinding,
        policy: {
          allowedToolIds,
          allowedSkillIds: session.agent?.skills.map((skill) => skill.skillId) ?? [],
        },
      };

      session.updatedAt = Date.now();
      session.rounds += 1;
      session.history.push({ role: "user", content: prompt });
      await recordAuditEvent({
        category: "session",
        action: "chat",
        outcome: "started",
        subject: session.id,
        summary: "chat started",
        sessionId: session.id,
        metadata: {
          messageLength: prompt.length,
          rounds: session.rounds,
        },
      });
      this.host.emitEvent("chat.started", {
        session: summarizeSession(session),
        message: prompt,
      });
      let result: AgentRunResult | null = null;
      if (callbacks.onAssistantDelta) {
        for await (const event of agentRuntime.stream(command)) {
          if (event.type === "text.delta") await callbacks.onAssistantDelta(event.delta);
          if (event.type === "run.final") result = event.result;
        }
      } else {
        result = await agentRuntime.generate(command);
      }
      if (!result) throw new Error("Mastra Agent stream 未返回 run.final。");
      if (result.status !== "succeeded") {
        const error = result.error ?? {
          code: "MASTRA_AGENT_EXECUTION_FAILED",
          message: "Mastra Agent 执行失败。",
        };
        await recordAuditEvent({
          category: "session",
          action: "chat",
          outcome: "failed",
          subject: session.id,
          summary: error.message,
          sessionId: session.id,
          metadata: {
            errorCode: error.code,
            rounds: session.rounds,
          },
        });
        terminalEvent = { type: "chat.failed", payload: { error } };
        return {
          ok: false,
          error,
          session: summarizeSession(session),
        };
      }
      session.history.push({ role: "assistant", content: result.text });
      session.updatedAt = Date.now();
      await recordAuditEvent({
        category: "session",
        action: "chat",
        outcome: "completed",
        subject: session.id,
        summary: "chat completed",
        sessionId: session.id,
        metadata: {
          messageCount: session.history.length,
          rounds: session.rounds,
        },
      });
      terminalEvent = { type: "chat.completed", payload: { assistant: result.text } };
      return {
        ok: true,
        session: summarizeSession(session),
        assistant: result.text,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      terminalEvent = { type: "chat.failed", payload: { error: { code: "AGENT_EXECUTION_FAILED", message } } };
      await recordAuditEvent({
        category: "session",
        action: "chat",
        outcome: "failed",
        subject: session.id,
        summary: message,
        sessionId: session.id,
        metadata: { rounds: session.rounds },
      });
      throw error;
    } finally {
      try {
        session.updatedAt = Date.now();
        await this.host.persistSession(session);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        terminalEvent = { type: "chat.failed", payload: { error: { code: "SESSION_PERSISTENCE_FAILED", message } } };
        throw error;
      } finally {
        this.host.releaseSession(session);
        // 接收事件的客户端会立即刷新列表，必须能读到已解除占用的会话。
        if (terminalEvent) this.host.emitEvent(terminalEvent.type, { ...terminalEvent.payload, session: summarizeSession(session) });
      }
    }
  }
}
