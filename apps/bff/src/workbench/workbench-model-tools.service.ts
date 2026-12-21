import { Inject, Injectable } from "@nestjs/common";
import type { WorkbenchToolCall } from "@orbit/runtime-contracts";
import { AgentProxyService } from "../runtime-connection/agent-proxy.service.js";
import { WorkbenchError } from "./workbench.errors.js";

/** 模型目录、连接检测与 Agent 配置的模型引用校验。 */
@Injectable()
export class WorkbenchModelTools {
  constructor(@Inject(AgentProxyService) private readonly runtime: AgentProxyService) {}

  async execute(call: WorkbenchToolCall, signal: AbortSignal) {
    const args = call.arguments;
    if (call.tool === "test_model_connection") {
      const catalog = await this.runtime.proxyJson({ method: "GET", pathname: "/model-connections", signal });
      const body = catalog.body as { connections?: Array<{ id: string; reference: string }> };
      const connection = body.connections?.find(item => item.reference === args.reference);
      if (!catalog.ok || !connection) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "模型连接不存在，请从目录选择当前引用。", 404);
      signal.throwIfAborted();
      const tested = await this.runtime.proxyJson({ method: "POST", pathname: `/model-connections/${encodeURIComponent(connection.id)}/test`, body: { reference: connection.reference }, signal });
      const result = tested.body as { ok?: boolean; durationMs?: number };
      if (!tested.ok || tested.status >= 400 || result.ok !== true) throw new WorkbenchError("WORKBENCH_MODEL_TEST_FAILED", "模型连接测试未通过，请在模型配置中检查连接。", 400);
      return { data: { reference: connection.reference, passed: true, durationMs: result.durationMs }, resources: [] };
    }
    if (call.tool === "list_models") {
      const response = await this.runtime.proxyJson({ method: "GET", pathname: "/model-connections", signal });
      const catalog = response.body as { connections?: Array<{ reference: string; name: string }>; configuredModels?: string[]; defaultModel?: string };
      if (!response.ok || response.status >= 400 || !Array.isArray(catalog?.connections) || !Array.isArray(catalog.configuredModels)) throw new WorkbenchError("WORKBENCH_UNAVAILABLE", "无法读取模型目录。", 503);
      return { data: { models: [...catalog.connections.map(({ reference, name }) => ({ reference, name })), ...catalog.configuredModels.map(reference => ({ reference, name: reference }))].slice(0, 50), defaultModel: catalog.defaultModel }, resources: [] };
    }
    throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "未知模型操作。");
  }

  /** 写入卡片前核对当前模型连接目录。 */
  async requireModel(modelId: string, signal?: AbortSignal) {
    const response = await this.runtime.proxyJson({ method: "GET", pathname: "/model-connections", signal });
    const catalog = response.body as { connections?: Array<{ reference: string }>; configuredModels?: string[]; defaultModel?: string };
    if (!response.ok || response.status >= 400 || !Array.isArray(catalog?.connections) || !Array.isArray(catalog.configuredModels)) throw new WorkbenchError("WORKBENCH_UNAVAILABLE", "无法核对模型目录。", 503);
    if (![...catalog.connections.map(item => item.reference), ...catalog.configuredModels, catalog.defaultModel].includes(modelId)) throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "运行模型不在当前目录中。");
  }
}
