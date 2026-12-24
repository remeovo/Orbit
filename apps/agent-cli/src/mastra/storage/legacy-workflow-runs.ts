import { open } from "node:fs/promises";
import { JSONParser, TokenType } from "@streamparser/json";
import type { StoredMastraWorkflowRun } from "./workflow-run-repository.js";

/** 逐条读取 v1 历史，避免迁移时把旧文件整体放进内存。 */
export async function* readLegacyWorkflowRuns(file: string): AsyncGenerator<StoredMastraWorkflowRun> {
  const handle = await open(file, "r").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!handle) return;

  const parser = new JSONParser({ paths: ["$.schemaVersion", "$.records.*"], keepStack: false, stringBufferSize: 64 * 1024 });
  const records: StoredMastraWorkflowRun[] = [];
  const invalidHistory = () => new Error("旧版 Workflow 运行历史的格式无效。");
  let versionSeen = false;
  let recordsSeen = false;
  let depth = 0;
  let property: string | undefined;
  let previous: TokenType | undefined;
  parser.onToken = ({ token, value }) => {
    // 不能订阅整个 records 容器，匹配父路径会使解析器保留所有子记录。
    if (depth === 1 && token === TokenType.STRING && (previous === TokenType.LEFT_BRACE || previous === TokenType.COMMA)) {
      property = typeof value === "string" ? value : undefined;
    }
    if (depth === 1 && previous === TokenType.COLON && property === "records") {
      if (recordsSeen || token !== TokenType.LEFT_BRACE) throw invalidHistory();
      recordsSeen = true;
    }
    if (token === TokenType.LEFT_BRACE || token === TokenType.LEFT_BRACKET) depth++;
    if (token === TokenType.RIGHT_BRACE || token === TokenType.RIGHT_BRACKET) depth--;
    previous = token;
  };
  parser.onValue = ({ key, value, stack }) => {
    if (stack.length === 1) {
      if (versionSeen || value !== 1) throw invalidHistory();
      versionSeen = true;
      return;
    }
    const record = value as StoredMastraWorkflowRun | undefined;
    if (typeof key !== "string" || record?.snapshot?.id !== key || !record.ir || typeof record.nativeRunId !== "string"
      || typeof record.runtimeWorkflowId !== "string") throw invalidHistory();
    records.push(record);
  };
  try {
    for await (const chunk of handle.createReadStream()) {
      parser.write(chunk);
      yield* records.splice(0);
    }
    if (!parser.isEnded) parser.end();
    if (!versionSeen || !recordsSeen) throw invalidHistory();
  } finally {
    await handle.close();
  }
}
