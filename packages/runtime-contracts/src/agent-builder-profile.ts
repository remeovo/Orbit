/** 实际注入的身份与方法标识，不包含正文、路径或凭据。 */
export type BuilderProfile = {
  identity: { id: "orbit-builder"; version: string; contentHash: string };
  skill: { id: "agent-authoring"; version: string; contentHash: string };
  fingerprint: string;
};
/** 用户明确采用新方法的记录，历史消息保留各自执行时的版本。 */
export type BuilderProfileChange = { at: number; revision: number; previous?: BuilderProfile; next: BuilderProfile };

/** 解析跨端身份快照；未知或畸形字段不进入版本轨道。 */
export function parseBuilderProfile(value: unknown): BuilderProfile {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("搭建身份版本无效。");
  const d = value as Record<string, unknown>;
  const parse = <T extends "orbit-builder" | "agent-authoring">(value: unknown, id: T) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("搭建身份版本无效。");
    const item = value as Record<string, unknown>;
    if (item.id !== id || typeof item.version !== "string" || !/^\d+\.\d+\.\d+$/.test(item.version) || item.version.length > 40
      || typeof item.contentHash !== "string" || !/^[a-f0-9]{64}$/.test(item.contentHash)
      || Object.keys(item).some(key => !["id", "version", "contentHash"].includes(key))) throw new Error("搭建身份版本无效。");
    return { id, version: item.version, contentHash: item.contentHash };
  };
  if (typeof d.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(d.fingerprint) || Object.keys(d).some(key => !["identity", "skill", "fingerprint"].includes(key))) throw new Error("搭建身份指纹无效。");
  return { identity: parse(d.identity, "orbit-builder"), skill: parse(d.skill, "agent-authoring"), fingerprint: d.fingerprint };
}

/** 同时核对字段与指纹，不能靠复用一个旧标签隐藏内容变化。 */
export function sameBuilderProfile(left: BuilderProfile, right: BuilderProfile) {
  return JSON.stringify(parseBuilderProfile(left)) === JSON.stringify(parseBuilderProfile(right));
}
