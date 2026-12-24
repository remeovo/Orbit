import { randomUUID } from "node:crypto";
import { Workflow } from "@mastra/core/workflows";

/** 产品 Workflow 通过 Mastra snapshot 恢复暂停状态，执行方持有活动 Run。 */
export class SnapshotBackedWorkflow extends Workflow {
  override async createRun(options?: Parameters<Workflow["createRun"]>[0]) {
    const mastra = this.mastra;
    if (!mastra?.getStorage()) return super.createRun(options);

    const runId = options?.runId || mastra.generateId({
      idType: "run", source: "workflow", entityId: this.id, resourceId: options?.resourceId,
    }) || randomUUID();
    try {
      return await super.createRun({ ...options, runId });
    } finally {
      // SDK 会持有暂停及恢复完成的 Run。存储接管查询，执行方持有取消和订阅所需的引用。
      this.runs.delete(runId);
    }
  }
}
