import { AGENT_SPACE_CSV_BYTES } from "@orbit/runtime-contracts";
import { AgentSpaceError } from "./agent-space-access.js";

/** 限制空间操作的字符串参数。 */
export function spaceText(value: unknown, limit: number) {
  if (typeof value !== "string" || !value.trim() || value.length > limit || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new AgentSpaceError(400, "SPACE_INPUT_INVALID", "空间操作的参数无效。");
  }
  return value.trim();
}

export function spaceCsv(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0") || /[\uD800-\uDFFF]/u.test(value)) {
    throw new AgentSpaceError(400, "SPACE_CSV_INVALID", "需要有效的 UTF-8 CSV。");
  }
  const bytes = Buffer.from(value, "utf8");
  if (bytes.length > AGENT_SPACE_CSV_BYTES) throw new AgentSpaceError(413, "SPACE_FILE_LIMIT", "CSV 超过 128 KiB。");
  return bytes;
}

export function spaceFileName(value: unknown) {
  const name = spaceText(value, 120);
  if (!/\.csv$/i.test(name) || /[/\\]/.test(name)) {
    throw new AgentSpaceError(400, "SPACE_CSV_NAME_INVALID", "文件名必须以 .csv 结尾。");
  }
  return name;
}
