import { AGENT_SPACE_CSV_BYTES } from "@orbit/runtime-contracts";
import { UserInputError } from "../../lib/errors/error-factory";

/** 空间表格以原始 UTF-8 文本提交给文件 API。 */
export async function readSpaceCsv(file: File) {
  if (!/\.csv$/i.test(file.name)) throw new UserInputError("请选择 .csv 文件。");
  if (file.size > AGENT_SPACE_CSV_BYTES) throw new UserInputError("文件不能超过 128 KiB。");
  try { return new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()); }
  catch { throw new UserInputError("无法读取文件。请将表格保存为 UTF-8 CSV 后重试。"); }
}
