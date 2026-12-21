import { isWorkbenchToolId, WORKBENCH_TOOLS, type WorkbenchResource, type WorkbenchToolCall, type WorkbenchToolId } from "@orbit/runtime-contracts";
import type { WorkbenchGrant } from "./workbench-grants.service.js";

/** 领域处理器使用 BFF 的执行身份和预留资源 ID，返回产品操作结果。 */
type WorkbenchToolHandler = (
  call: WorkbenchToolCall,
  context: { scope: WorkbenchGrant; reservedId: string; resources: WorkbenchResource[] },
) => Promise<{ data: Record<string, unknown>; resources: WorkbenchResource[] }>;

/** 模块的共享工具定义和 BFF 处理器。 */
export type WorkbenchToolRegistration = {
  definitions: Readonly<Partial<typeof WORKBENCH_TOOLS>>;
  execute: WorkbenchToolHandler;
};

/** 一次装配，由同一份目录决定 Runtime 可见工具及 BFF 可执行的回调。 */
export class WorkbenchToolRegistry {
  private readonly handlers = new Map<WorkbenchToolId, WorkbenchToolHandler>();
  readonly toolIds: readonly WorkbenchToolId[];

  constructor(registrations: readonly WorkbenchToolRegistration[]) {
    for (const { definitions, execute } of registrations) {
      for (const id of Object.keys(definitions)) {
        if (!isWorkbenchToolId(id) || definitions[id] !== WORKBENCH_TOOLS[id]) throw new Error(`缺少共享工具定义：${id}`);
        if (this.handlers.has(id)) throw new Error(`主助手工具重复注册：${id}`);
        if (typeof execute !== "function") throw new Error(`缺少主助手工具处理器：${id}`);
        this.handlers.set(id, execute);
      }
    }
    this.toolIds = Object.freeze([...this.handlers.keys()]);
  }

  /** 只返回已装配模块的实际处理器。 */
  get(id: WorkbenchToolId) {
    return this.handlers.get(id);
  }
}
