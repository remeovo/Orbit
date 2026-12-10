/** 主会话附件只展示校验后的元信息；JSON 包正文留在 BFF，不进入模型上下文。 */
export type WorkbenchAttachment = {
  id: string; sessionId: string; name: string; bytes: number; sha256: string;
  skillId: string; version: string; skillName: string; description: string;
  createdAt: number; expiresAt: number; importedAt?: number;
};
/** 首版只接受 JSON 技能包，总量、单会话数量和有效期由部署固定。 */
export const WORKBENCH_ATTACHMENT_LIMITS = Object.freeze({ maxBytes: 512 * 1024, maxPerSession: 8, maxTotal: 100, ttlMs: 24 * 60 * 60 * 1000 });
