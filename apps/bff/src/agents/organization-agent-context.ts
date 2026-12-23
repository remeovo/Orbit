import { ORGANIZATION_AGENT_FIXED_CONTEXT_LIMIT_BYTES, ORGANIZATION_INSTRUCTION_SEPARATOR } from "@orbit/runtime-contracts";
import { OrganizationSessionError } from "../sessions/organization-sessions.errors.js";

/** 固定指令与技能须给至少一个字节的用户消息留出空间；历史和实际消息仍由执行端按次校验。 */
export function assertOrganizationAgentContext(instructions: readonly string[]) {
  // 与 M2 模型执行端一致：system instructions 后还有换行及非空 user content。
  if (Buffer.byteLength(instructions.join(ORGANIZATION_INSTRUCTION_SEPARATOR), "utf8") > ORGANIZATION_AGENT_FIXED_CONTEXT_LIMIT_BYTES) {
    throw new OrganizationSessionError(413, "AGENT_CONTEXT_LIMIT", "Agent 指令和技能内容合计超过模型输入预算，请精简后再保存或发布。");
  }
}
