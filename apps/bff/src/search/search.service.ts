import { Inject, Injectable } from "@nestjs/common";
import { rankWorkbenchSearch, workbenchSearchKinds, type WorkbenchSearchInput, type WorkbenchSearchPage, type WorkbenchSearchResult } from "@orbit/runtime-contracts";
import { AgentProfileService } from "../agents/agent-profile.service.js";
import { WorkbenchStateService } from "../workbench/workbench-state.service.js";
import { WorkflowsService } from "../workflows/workflows.service.js";
import { SessionSearchService } from "../sessions/session-search.service.js";

/** 合并本地领域候选项，保留部分来源失败时仍可使用的结果。 */
@Injectable()
export class SearchService {
  constructor(
    @Inject(WorkbenchStateService) private readonly workbench: WorkbenchStateService,
    @Inject(SessionSearchService) private readonly sessions: SessionSearchService,
    @Inject(AgentProfileService) private readonly agents: AgentProfileService,
    @Inject(WorkflowsService) private readonly workflows: WorkflowsService,
  ) {}

  /** 限量读取各来源，应用统一排序和全局结果上限。 */
  async query(input: WorkbenchSearchInput, signal: AbortSignal): Promise<WorkbenchSearchResult> {
    const kinds = input.kind ? [input.kind] : workbenchSearchKinds;
    const sources: Record<typeof workbenchSearchKinds[number], () => WorkbenchSearchPage | Promise<WorkbenchSearchPage>> = {
      workbench: () => this.workbench.searchSessionTitles(input),
      session: () => this.sessions.searchTitles(input, signal),
      agent: () => this.agents.searchNames(input),
      workflow: () => this.workflows.searchNames(input),
    };
    const results = await Promise.allSettled(kinds.map(async kind => {
      signal.throwIfAborted();
      return sources[kind]();
    }));
    signal.throwIfAborted();
    const unavailable = kinds.filter((_, index) => results[index].status === "rejected");
    const pages = results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
    const ranked = rankWorkbenchSearch(input, pages.flatMap(page => page.items));
    return { ...ranked, hasMore: ranked.hasMore || pages.some(page => page.hasMore), unavailable };
  }
}
