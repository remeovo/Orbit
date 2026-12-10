/** 配置助手可以修改的方案字段；来源记录与方案使用同一组字段。 */
export const BUILDER_PLAN_FIELDS = ["name", "description", "systemPrompt", "preferences", "modelId", "skillIds"] as const;
export type BuilderPlanField = typeof BUILDER_PLAN_FIELDS[number];
/** AI 引用的本轮用户原文，仅证明引用出处，不代表用户确认 AI 转写的配置。 */
export type BuilderRequirementReference = { field: BuilderPlanField; messageId: string; quote: string };
/** 字段最后一次有效修改的作者和依据；旧数据缺失来源时保持未知。 */
export type BuilderFieldSource = { revision: number; at: number } & (
  | { kind: "existing" | "manual" }
  | { kind: "ai"; turnId: string; callId?: string; requirement?: Omit<BuilderRequirementReference, "field"> }
);
export type BuilderPlanSources = Partial<Record<BuilderPlanField, BuilderFieldSource>>;

/** 严格解析引用元数据，用户消息的归属及原文由执行端和 BFF 分别核对。 */
export function parseBuilderRequirements(value: unknown): BuilderRequirementReference[] {
  if (!Array.isArray(value) || value.length > 6) throw new Error("方案引用数量无效。");
  const result = value.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("方案引用无效。");
    const d = item as Record<string, unknown>;
    if (!BUILDER_PLAN_FIELDS.some(field => field === d.field) || typeof d.messageId !== "string" || !/^[\w-]{1,80}$/.test(d.messageId)
      || typeof d.quote !== "string" || !d.quote.trim() || d.quote.length > 240
      || Object.keys(d).some(key => !["field", "messageId", "quote"].includes(key))) throw new Error("方案引用无效。");
    return { field: d.field as BuilderPlanField, messageId: d.messageId, quote: d.quote };
  });
  if (new Set(result.map(item => item.field)).size !== result.length) throw new Error("方案字段引用重复。");
  return result;
}

/** 字段来源不允许通过附加 confirmed 等字段伪造人工确认。 */
export function parseBuilderPlanSources(value: unknown): BuilderPlanSources {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("方案来源无效。");
  const sources: BuilderPlanSources = {};
  for (const [key, valueSource] of Object.entries(value)) {
    if (!BUILDER_PLAN_FIELDS.some(field => field === key) || !valueSource || typeof valueSource !== "object" || Array.isArray(valueSource)) throw new Error("方案来源字段无效。");
    const d = valueSource as Record<string, unknown>;
    if (!Number.isSafeInteger(d.revision) || Number(d.revision) < 0 || !Number.isSafeInteger(d.at) || Number(d.at) < 0) throw new Error("方案来源修订无效。");
    let source: BuilderFieldSource;
    if (d.kind === "manual" || d.kind === "existing") {
      if (Object.keys(d).some(key => !["kind", "revision", "at"].includes(key))) throw new Error("人工或已有配置来源无效。");
      source = { kind: d.kind, revision: Number(d.revision), at: Number(d.at) };
    } else if (d.kind === "ai") {
      if (typeof d.turnId !== "string" || !/^[\w-]{1,80}$/.test(d.turnId)
        || (d.callId !== undefined && (typeof d.callId !== "string" || !d.callId || d.callId.length > 200))
        || Object.keys(d).some(key => !["kind", "revision", "at", "turnId", "callId", "requirement"].includes(key))) throw new Error("AI 方案来源无效。");
      let requirement: Omit<BuilderRequirementReference, "field"> | undefined;
      if (d.requirement !== undefined) {
        if (!d.requirement || typeof d.requirement !== "object" || Array.isArray(d.requirement) || Object.keys(d.requirement).some(key => !["messageId", "quote"].includes(key))) throw new Error("方案来源引用无效。");
        const [reference] = parseBuilderRequirements([{ ...d.requirement, field: key }]);
        if (reference!.messageId !== d.turnId) throw new Error("方案来源引用不属于本回合。");
        requirement = { messageId: reference!.messageId, quote: reference!.quote };
      }
      source = { kind: "ai", revision: Number(d.revision), at: Number(d.at), turnId: d.turnId, ...(d.callId ? { callId: String(d.callId) } : {}), ...(requirement ? { requirement } : {}) };
    } else throw new Error("方案来源类型无效。");
    sources[key as BuilderPlanField] = source;
  }
  return sources;
}
