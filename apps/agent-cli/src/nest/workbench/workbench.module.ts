import { Body, Controller, HttpCode, Inject, Module, Post, Res, type DynamicModule } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import type { Mastra } from "@mastra/core/mastra";
import type { WorkbenchRuntimeEvent, WorkbenchRuntimeInput } from "@orbit/runtime-contracts";
import { MastraWorkbenchAdapter } from "../../mastra/workbench/workbench-adapter.js";
import { WorkbenchRuntimeError } from "../../mastra/workbench/workbench-runtime-error.js";

@Controller("workbench")
class WorkbenchRuntimeController {
  constructor(@Inject(MastraWorkbenchAdapter) private readonly adapter: MastraWorkbenchAdapter) {}
  @Post("turn") @HttpCode(200)
  async turn(@Body() input: WorkbenchRuntimeInput, @Res() res: ServerResponse) {
    const controller = new AbortController();
    const close = () => controller.abort(); res.once("close", close);
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8"); res.setHeader("Cache-Control", "no-store"); res.flushHeaders();
    const emit = (event: WorkbenchRuntimeEvent) => { if (!res.destroyed) res.write(`${JSON.stringify(event)}\n`); };
    try { emit({ type: "result", ...await this.adapter.turn(input, emit, controller.signal) }); }
    catch (error) { if (!controller.signal.aborted) emit({ type: "error", code: error instanceof WorkbenchRuntimeError ? error.code : "WORKBENCH_MODEL_FAILED", message: error instanceof WorkbenchRuntimeError ? error.message : "主助手执行失败。" }); }
    finally { res.off("close", close); res.end(); }
  }
}
/** 主助手与配置助手分别装配，复用同一个 Mastra 宿主和模型解析。 */
@Module({})
export class WorkbenchRuntimeModule {
  static register(mastra: Mastra): DynamicModule {
    return { module: WorkbenchRuntimeModule, controllers: [WorkbenchRuntimeController], providers: [{ provide: MastraWorkbenchAdapter, useValue: new MastraWorkbenchAdapter({ mastra }) }] };
  }
}
