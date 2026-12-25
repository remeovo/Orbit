import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MastraAgentRunRepository } from "../../../../src/mastra/storage/agent-run-repository.js";

let root = "";

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});

describe("mastra/storage/agent-run-repository", () => {
  it("从旧版导入历史后，后续读取和写入使用 SQLite", async () => {
    root = await mkdtemp(path.join(tmpdir(), "orbit-mastra-agent-runs-"));
    const mappings = path.join(root, ".runtime/mastra/v1/mappings");
    await mkdir(mappings, { recursive: true });
    const legacy = path.join(mappings, "agent-runs.json");
    const old = {
      id: "old", status: "succeeded", createdAt: 1, startedAt: 1, finishedAt: 2,
      sessionId: "session", resourceId: "resource", threadId: "thread",
      binding: { backend: "mastra", adapterVersion: "mastra-agent-v1", nativeRunId: "old-native" },
      text: "旧版结果".repeat(20_000), toolExecutions: [],
    } as const;
    const source = JSON.stringify({ schemaVersion: 1, records: { old } });
    await writeFile(legacy, source);
    const repository = new MastraAgentRunRepository({ root });
    const next = { ...old, id: "new", text: "新结果", toolExecutions: [] };
    const other = new MastraAgentRunRepository({ root });
    await Promise.all([repository.finish(next), other.get("old")]);

    expect(await readFile(legacy, "utf8")).toBe(source);
    await expect(new MastraAgentRunRepository({ root }).get("old")).resolves.toEqual(old);
    await expect(other.get("new")).resolves.toEqual(next);
  });

  it("持久化 Agent run query 状态并保持终态不可逆", async () => {
    root = await mkdtemp(path.join(tmpdir(), "orbit-mastra-agent-runs-"));
    const repository = new MastraAgentRunRepository({ root });
    await repository.create({
      id: "run-1",
      status: "running",
      createdAt: 1,
      startedAt: 1,
      sessionId: "session-1",
      resourceId: "resource-1",
      threadId: "thread-1",
      binding: { backend: "mastra", adapterVersion: "mastra-agent-v1", nativeRunId: "native-1" },
    });
    const completed = await repository.finish({
      id: "run-1",
      status: "succeeded",
      createdAt: 1,
      startedAt: 1,
      finishedAt: 2,
      sessionId: "session-1",
      resourceId: "resource-1",
      threadId: "thread-1",
      binding: { backend: "mastra", adapterVersion: "mastra-agent-v1", nativeRunId: "native-1" },
      text: "done",
      toolExecutions: [],
    });

    await expect(repository.finish({ ...completed, status: "failed" })).resolves.toEqual(completed);
    await expect(new MastraAgentRunRepository({ root }).get("run-1")).resolves.toEqual(completed);
  });
});
