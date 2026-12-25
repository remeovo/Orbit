/** 本地工作台支持按标题查找的资源类型。 */
export const workbenchSearchKinds = ["workbench", "session", "agent", "workflow"] as const;
export type WorkbenchSearchKind = typeof workbenchSearchKinds[number];
export const workbenchSearchLimit = 20;
export const workbenchSearchQueryLimit = 120;

/** 可按类型筛选，也可重新确认某条结果仍然可打开。 */
export type WorkbenchSearchInput = { query: string; kind?: WorkbenchSearchKind; targetId?: string };
/** 打开结果只依赖类型和原始 ID，详情仍由资源页面读取。 */
export type WorkbenchSearchHit = {
  kind: WorkbenchSearchKind;
  id: string;
  title: string;
  updatedAt: number;
  workspaceId?: string | null;
  agentName?: string;
};
/** 返回有上限的候选项及是否可以进一步缩小范围。 */
export type WorkbenchSearchPage = { items: WorkbenchSearchHit[]; hasMore: boolean };
/** 单个来源失败时，已完成的查询结果仍可使用。 */
export type WorkbenchSearchResult = WorkbenchSearchPage & { unavailable: WorkbenchSearchKind[] };

/** 统一匹配中文全半角、兼容字符和英文大小写。 */
export function normalizeWorkbenchSearchText(text: string) {
  return text.normalize("NFKC").trim().toLowerCase();
}

/** 验证搜索边界，避免空关键词、非法类别及无类型的 ID 查询。 */
export function parseWorkbenchSearchInput(value: unknown): WorkbenchSearchInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("请填写搜索关键词。");
  const { query, kind, targetId } = value as Record<string, unknown>;
  if (typeof query !== "string" || query.length > workbenchSearchQueryLimit || !normalizeWorkbenchSearchText(query)) {
    throw new Error(`搜索关键词须为 1 至 ${workbenchSearchQueryLimit} 字符。`);
  }
  if (kind !== undefined && !workbenchSearchKinds.some(candidate => candidate === kind)) throw new Error("搜索类别无效。");
  if (targetId !== undefined && (kind === undefined || typeof targetId !== "string" || !targetId.trim() || targetId.length > 200)) {
    throw new Error("搜索目标无效。");
  }
  return { query: query.trim(), ...(kind === undefined ? {} : { kind: kind as WorkbenchSearchKind }),
    ...(typeof targetId === "string" ? { targetId } : {}) };
}

/** 在任意来源上使用同一排序规则，只保留前 20 条及一条溢出记录。 */
export function rankWorkbenchSearch(input: WorkbenchSearchInput, hits: Iterable<WorkbenchSearchHit>): WorkbenchSearchPage {
  const query = normalizeWorkbenchSearchText(input.query);
  if (!query) return { items: [], hasMore: false };
  const best: Array<{ hit: WorkbenchSearchHit; rank: number }> = [];
  const compare = (a: typeof best[number], b: typeof best[number]) =>
    a.rank - b.rank || b.hit.updatedAt - a.hit.updatedAt || a.hit.kind.localeCompare(b.hit.kind) || a.hit.id.localeCompare(b.hit.id);
  for (const hit of hits) {
    if ((input.kind && hit.kind !== input.kind) || (input.targetId && hit.id !== input.targetId)) continue;
    const title = normalizeWorkbenchSearchText(hit.title);
    const position = title.indexOf(query);
    if (position < 0) continue;
    const rank = position > 0 ? 2 : title === query ? 0 : 1;
    const candidate = { hit, rank };
    const last = best.at(-1);
    if (best.length > workbenchSearchLimit && last && compare(candidate, last) >= 0) continue;
    best.push(candidate);
    best.sort(compare);
    if (best.length > workbenchSearchLimit + 1) best.pop();
  }
  return { items: best.slice(0, workbenchSearchLimit).map(({ hit }) => hit), hasMore: best.length > workbenchSearchLimit };
}
