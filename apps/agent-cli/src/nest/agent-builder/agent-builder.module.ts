import { BuilderRuntimeError } from "../../mastra/builder/builder-runtime-error.js";
import { Body, Controller, Get, HttpCode, Inject, Module, Post, Res, type DynamicModule } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import { AGENT_BUILDER_TURN_TIMEOUT_MS, type AgentBuilderEvent, type AgentBuilderTurnInput } from "@orbit/runtime-contracts";
import { MastraAgentBuilderAdapter } from "../../mastra/builder/agent-builder-adapter.js";
import type { Mastra } from "@mastra/core/mastra";
import { ORBIT_MASTRA_MEMORY_KEY } from "../../mastra/memory/factory.js";

@Controller("agent-builder")
class AgentBuilderRuntimeController {
  constructor(@Inject(MastraAgentBuilderAdapter) private readonly adapter: MastraAgentBuilderAdapter) {}
  @Get("profile") profile(@Res() res: ServerResponse) {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    try { res.setHeader("Cache-Control", "no-store"); res.end(JSON.stringify(this.adapter.profile())); }
    catch { res.statusCode = 503; res.end(JSON.stringify({ code: "BUILDER_PROFILE_INVALID", message: "配置助手身份或 Skill 加载失败，请检查部署文件。" })); }
  }
  @Post("turn")
  @HttpCode(200)
  async turn(@Body() input: AgentBuilderTurnInput, @Res() res: ServerResponse) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("搭建响应超时，请重试。")), AGENT_BUILDER_TURN_TIMEOUT_MS);
    const close = () => controller.abort();
    res.once("close", close);
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    // 归纳可能先于首个文本/工具事件；及时响应，避免被上游建连时限误判。
    res.flushHeaders();
    const emit = (event: AgentBuilderEvent) => { if (!res.destroyed) res.write(`${JSON.stringify(event)}\n`); };
    try { emit({ type: "result", result: await this.adapter.turn(input, emit, controller.signal) }); }
    catch (error) { emit({ type: "error", code: controller.signal.aborted ? "BUILDER_TIMEOUT" : error instanceof BuilderRuntimeError ? error.code : "BUILDER_MODEL_FAILED", message: error instanceof Error ? error.message : "搭建失败" }); }
    finally { clearTimeout(timer); res.off("close", close); res.end(); }
  }
}
/** 独立搭建领域入口，复用共享 Mastra 与 Memory，不暴露通用宿主工具。 */
@Module({})
export class AgentBuilderRuntimeModule {
  static register(mastra: Mastra): DynamicModule {
    return { module: AgentBuilderRuntimeModule, controllers: [AgentBuilderRuntimeController], providers: [{ provide: MastraAgentBuilderAdapter, useFactory: () => {
      return new MastraAgentBuilderAdapter({ mastra, memory: mastra.listMemory()?.[ORBIT_MASTRA_MEMORY_KEY] });
    } }] };
  }
}
