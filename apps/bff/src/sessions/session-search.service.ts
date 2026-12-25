import { Inject, Injectable } from "@nestjs/common";
import { workbenchSearchLimit, type WorkbenchSearchHit, type WorkbenchSearchInput, type WorkbenchSearchPage } from "@orbit/runtime-contracts";
import { AgentProxyService, getObject } from "../runtime-connection/agent-proxy.service.js";

/** 普通会话由 Runtime 查找，只将合约内的候选项交给 BFF。 */
@Injectable()
export class SessionSearchService {
  constructor(@Inject(AgentProxyService) private readonly runtime: AgentProxyService) {}

  /** 运行时故障由调用方标记，本地来源可继续返回结果。 */
  async searchTitles(input: WorkbenchSearchInput, signal: AbortSignal): Promise<WorkbenchSearchPage> {
    const response = await this.runtime.searchSessionTitles(input, signal);
    const { items, hasMore } = getObject(response.body);
    if (!response.ok || response.status !== 200 || !Array.isArray(items) || items.length > workbenchSearchLimit || typeof hasMore !== "boolean") {
      throw new Error("普通会话搜索暂不可用。");
    }
    return { hasMore, items: items.map(value => {
      const { kind, id, title, updatedAt, agentName } = getObject(value);
      if (kind !== "session" || typeof id !== "string" || typeof title !== "string" || typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) {
        throw new Error("普通会话搜索响应无效。");
      }
      return { kind, id, title, updatedAt, ...(typeof agentName === "string" && agentName.trim() ? { agentName } : {}) } satisfies WorkbenchSearchHit;
    }) };
  }
}
