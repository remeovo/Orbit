/** 主助手向产品边界暴露的稳定错误分类，不携带上游响应正文。 */
export class WorkbenchRuntimeError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
