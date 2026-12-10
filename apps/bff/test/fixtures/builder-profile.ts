import type { BuilderProfile } from "@orbit/runtime-contracts";
/** 固定的 Runtime 边界快照，测试不依赖部署 Skill 的正文。 */
export const builderProfile: BuilderProfile = {
  identity: { id: "orbit-builder", version: "1.0.0", contentHash: "a".repeat(64) },
  skill: { id: "agent-authoring", version: "1.1.0", contentHash: "b".repeat(64) },
  fingerprint: "c".repeat(64),
};
