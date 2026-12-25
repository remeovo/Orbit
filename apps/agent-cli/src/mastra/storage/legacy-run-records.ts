import { open } from "node:fs/promises";
import { JSONParser, TokenType } from "@streamparser/json";

/** 逐条读取 v1 历史，避免迁移时把旧文件整体放进内存。 */
export async function* readLegacyRunRecords<T>(
  file: string,
  invalidMessage: string,
  isRecord: (key: string, value: unknown) => value is T,
): AsyncGenerator<T> {
  const handle = await open(file, "r").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!handle) return;

  const parser = new JSONParser({ paths: ["$.schemaVersion", "$.records.*"], keepStack: false, stringBufferSize: 64 * 1024 });
  const records: T[] = [];
  const invalidHistory = () => new Error(invalidMessage);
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
    if (typeof key !== "string" || !isRecord(key, value)) throw invalidHistory();
    records.push(value);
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
