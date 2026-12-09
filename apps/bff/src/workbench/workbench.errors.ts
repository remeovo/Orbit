/** 可由 HTTP 映射的工作台领域错误，保留明确的冲突、只读与资源边界。 */
export class WorkbenchError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) { super(message); }
}
