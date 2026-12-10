import { randomUUID } from "node:crypto";
import { Agent } from "@mastra/core/agent";
import { noopLogger } from "@mastra/core/logger";
import { z } from "zod";
import { ModelConnectionError } from "../../services/model-connection-store.js";
import { ModelCatalog } from "./model-catalog.js";
import { resolveMastraModel } from "./model-resolver.js";

/** 显式连接探测：只测当前引用，无工具、记忆或隐式重试，不返回模型正文及上游错误。 */
export class ModelConnectionTest {
  private readonly running = new Set<string>();
  constructor(private readonly catalog: ModelCatalog) {}
  async test(id: string, input: unknown, cancelled: AbortSignal) {
    const parsed = z.object({ reference: z.string().min(1).max(200) }).strict().safeParse(input);
    if (!parsed.success) throw new ModelConnectionError("请提供当前模型引用，不能提交额外配置。");
    const connection = this.catalog.listConnections().connections.find(item => item.id === id && item.reference === parsed.data.reference);
    if (!connection) throw new ModelConnectionError("模型连接已变化或不存在，请刷新后重试。", "MODEL_CONNECTION_CONFLICT", 409);
    if (this.running.has(id)) throw new ModelConnectionError("该模型正在测试，请稍后重试。", "MODEL_CONNECTION_BUSY", 409);
    this.running.add(id);
    const signal = AbortSignal.any([cancelled, AbortSignal.timeout(15000)]), started = performance.now();
    try {
      signal.throwIfAborted();
      const resolved = await resolveMastraModel(connection.reference, this.catalog);
      const agent = new Agent({ id: randomUUID(), name: "Connection test", instructions: "Reply OK only.", model: resolved.model, tools: {}, maxRetries: 0 });
      agent.__registerPrimitives({ logger: noopLogger });
      const output = await agent.stream([{ role: "user", content: "Reply OK." }], { abortSignal: signal, activeTools: [], maxSteps: 1, modelSettings: { maxOutputTokens: 128, maxRetries: 0 } });
      for await (const chunk of output.fullStream) if (chunk.type === "error") throw new Error("upstream failure");
      const text = await output.text;
      if (signal.aborted || output.error || !text.trim()) throw new Error("incomplete response");
      return { ok: true, durationMs: Math.round(performance.now() - started), modelId: connection.modelId };
    } catch {
      throw new ModelConnectionError(signal.aborted ? "模型测试已停止或超时。" : "模型连接测试失败，请检查地址、模型名称、凭据及额度。", signal.aborted ? "MODEL_CONNECTION_TEST_TIMEOUT" : "MODEL_CONNECTION_TEST_FAILED", signal.aborted ? 504 : 400);
    } finally { this.running.delete(id); }
  }
}
