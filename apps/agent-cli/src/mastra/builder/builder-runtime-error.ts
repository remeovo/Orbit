import type { BuilderRuntimeErrorCode } from "@orbit/runtime-contracts";

/** 运行层仅向 BFF 暴露稳定错误分类，正文仍经模型边界脱敏。 */
export class BuilderRuntimeError extends Error {
  constructor(readonly code: BuilderRuntimeErrorCode, message: string) { super(message); }
}

/** 归纳模型提交了无法从本批原文解析的来源 ID。 */
export class BuilderSummaryReferenceError extends BuilderRuntimeError {
  constructor() { super("BUILDER_CONTEXT_FAILED", "设计记忆引用了不存在的原文片段，原始历史仍保留。"); }
}

/** 摘要生成达到模型输出上限，返回的内容不能用作记忆。 */
export class BuilderSummaryTruncatedError extends BuilderRuntimeError {
  constructor() { super("BUILDER_CONTEXT_FAILED", "设计记忆归纳失败或被截断，原始历史仍保留。"); }
}

/** 摘要不符合 JSON 约定，无法持久化。 */
export class BuilderSummaryFormatError extends BuilderRuntimeError {
  constructor() { super("BUILDER_CONTEXT_FAILED", "设计记忆不是有效 JSON，原始历史仍保留。"); }
}
