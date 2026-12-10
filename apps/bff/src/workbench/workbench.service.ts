import { Inject, Injectable } from "@nestjs/common";
import { parseWorkbenchCreate, type ModelConnectionCatalog } from "@orbit/runtime-contracts";
import { AgentProxyService } from "../runtime-connection/agent-proxy.service.js";
import { WorkbenchStateService } from "./workbench-state.service.js";
import { WorkbenchError } from "./workbench.errors.js";

/** 工作台产品装配边界：校验可用目录；状态服务不依赖 Runtime 或业务 Agent 服务。 */
@Injectable()
export class WorkbenchService {
  constructor(@Inject(WorkbenchStateService) private readonly state: WorkbenchStateService, @Inject(AgentProxyService) private readonly runtime: AgentProxyService) {}
  async create(value: unknown) {
    let input;
    try { input = parseWorkbenchCreate(value); }
    catch (error) { throw new WorkbenchError("WORKBENCH_INPUT_INVALID", error instanceof Error ? error.message : "主会话配置无效。"); }
    const result = await this.runtime.proxyJson({ method: "GET", pathname: "/model-connections" });
    if (!result.ok || result.status >= 400) throw new WorkbenchError("WORKBENCH_UNAVAILABLE", "无法读取模型目录，主会话尚未创建。", 503);
    const catalog = result.body as ModelConnectionCatalog;
    if (!Array.isArray(catalog?.connections) || !Array.isArray(catalog.configuredModels) || typeof catalog.defaultModel !== "string"
      || catalog.connections.some(model => !model || typeof model.reference !== "string" || !model.reference.trim())
      || catalog.configuredModels.some(model => typeof model !== "string" || !model.trim())) throw new WorkbenchError("WORKBENCH_UNAVAILABLE", "模型目录格式无效。", 502);
    const references = [...catalog.connections.map(model => model.reference), ...catalog.configuredModels, catalog.defaultModel];
    if (!references.includes(input.modelId)) throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "规划模型不在当前可用目录中。");
    return this.state.create(input);
  }
}
