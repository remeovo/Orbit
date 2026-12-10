import { describe, expect, it } from "vitest";
import { createWorkflowDraft } from "./workflow-store";
import { clearWorkflowRecovery, readWorkflowRecovery, writeWorkflowRecovery } from "./workflow-recovery-cache";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem(key: string) { return values.get(key) ?? null; },
    setItem(key: string, value: string) { values.set(key, value); },
  };
}

describe("workflow recovery cache", () => {
  it("只恢复与服务端 revision 匹配的未提交副本", () => {
    const storage = memoryStorage();
    const server = createWorkflowDraft();
    const local = { ...server, name: "浏览器未提交修改" };
    writeWorkflowRecovery(storage, server.revision, local);
    expect(readWorkflowRecovery(storage, server)?.name).toBe("浏览器未提交修改");
    expect(readWorkflowRecovery(storage, { ...server, revision: 1 })).toBeNull();
    clearWorkflowRecovery(storage, server.id);
    expect(readWorkflowRecovery(storage, server)).toBeNull();
  });
  it("忽略旧缓存键", () => {
    const storage = memoryStorage();
    const server = createWorkflowDraft();
    const draft = { ...server, name: "旧版未提交修改" };
    storage.setItem("agent-web-console-sop-recovery-v1", JSON.stringify({ [server.id]: { serverRevision: server.revision, savedAt: 1, draft } }));
    expect(readWorkflowRecovery(storage, server)).toBeNull();
  });
});
