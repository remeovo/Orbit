import type { BuilderRuntimeErrorCode } from "@orbit/runtime-contracts";

/** 运行层仅向 BFF 暴露稳定错误分类，正文仍经模型边界脱敏。 */
export class BuilderRuntimeError extends Error {
  constructor(readonly code: BuilderRuntimeErrorCode, message: string) { super(message); }
}
