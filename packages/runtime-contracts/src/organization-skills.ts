import { ORGANIZATION_MODEL_LIMITS } from "./model-connections.js";

/** SaaS 只接受说明型 UTF-8 文本包；此契约不授予脚本、文件或网络执行权限。 */
export type OrganizationTextSkillPackage = { files: Array<{ path: string; content: string }> };

/** 组织上传 API 与浏览器导入共用的包大小限制。 */
export const organizationSkillPackageLimits = { files: 32, fileBytes: 8192, textBytes: 16_384, jsonBytes: 65_536 };

/** ZIP 往返使用的规范相对路径，包含可移植的说明文本和授权文件。 */
export function isPortableSkillTextPath(path: string): boolean {
  return path.length <= 160 && !/^scripts(?:\/|$)/i.test(path) && (
    /^(?:[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\/)*[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.(md|txt|json)$/i.test(path)
    || isSkillLicensePath(path)
  );
}

/** 无扩展名的许可文件随包转移，模型调用时无需加载。 */
export function isSkillLicensePath(path: string): boolean {
  return /^(LICENSE|NOTICE)$/i.test(path);
}

/** 组织 Skill 合计预算及固定指令之间的分隔符。 */
export const ORGANIZATION_SKILL_CONTEXT_LIMIT_BYTES = 3_500;
export const ORGANIZATION_INSTRUCTION_SEPARATOR = "\n\n";

/** 固定指令的上限为模型预算减去换行与至少一个字节的用户消息。 */
export const ORGANIZATION_AGENT_FIXED_CONTEXT_LIMIT_BYTES = ORGANIZATION_MODEL_LIMITS.promptBytes - 2;

/** 与服务端发送给模型的说明型技能格式一致。输入须使用已校验包的文件顺序。 */
export function formatOrganizationSkillInstruction(skill: Pick<OrganizationSkillVersion, "reference" | "version" | "packageSha256">, pack: OrganizationTextSkillPackage): string {
  const content = pack.files.filter(file => file.path !== "skill.json" && file.path !== "permissions.json" && !isSkillLicensePath(file.path))
    .map(file => `File: ${file.path}\n${file.content}`).join(ORGANIZATION_INSTRUCTION_SEPARATOR);
  return `Instruction-only skill ${skill.reference}@${skill.version} (${skill.packageSha256}). No tool permissions are granted.\n${content}`;
}

/** Agent 职责与各绑定的实际模型文本计量，含指令间的分隔字节。 */
export function measureOrganizationAgentContext(instructions: string, skillSizes: readonly number[]) {
  const separatorBytes = ORGANIZATION_INSTRUCTION_SEPARATOR.length;
  const skillBytes = skillSizes.reduce((total, bytes) => total + bytes, 0) + Math.max(0, skillSizes.length - 1) * separatorBytes;
  return {
    skillBytes,
    fixedBytes: new TextEncoder().encode(instructions.trim()).byteLength + skillBytes + (skillSizes.length ? separatorBytes : 0),
  };
}

/** 搜索匹配名称、ID 与版本；状态筛选把活跃草稿和发布版本分开。 */
export type OrganizationSkillDirectoryFilters = {
  query?: string;
  skillId?: string;
  status?: "" | "draft" | "published" | "disabled" | "withdrawn" | "reclaimed";
};

/** 固定技能版本摘要；reference 为服务端生成的命名空间引用，不能用本机 skill ID 替代。 */
export type OrganizationSkillVersion = {
  reference: string; scope: "organization" | "public"; skillId: string; name: string; version: string;
  state: "active" | "disabled" | "withdrawn" | "reclaimed"; revision: number;
  packageSha256: string; bytes: number; published: boolean; createdBy: string; createdAt: number; publishedAt?: number;
};

/** 单版本详情中的模型字节数。正文已回收时省略此字段。 */
export type OrganizationSkillDetails = OrganizationSkillVersion & { contextBytes?: number };

/** 草稿写入以打开编辑器时的修订为准，避免覆盖其他成员的保存。 */
export type OrganizationSkillDraftRevision = { expectedRevision: number };
export type OrganizationSkillDraftUpdate = OrganizationSkillDraftRevision & { package: OrganizationTextSkillPackage };

/** 显式版本生命周期命令；撤回不可恢复，回收保留身份墓碑。 */
export type OrganizationSkillTransition = "disable" | "restore" | "withdraw" | "reclaim";
/** 引用结果有界返回，总数用于展示并阻止错误回收。 */
export type OrganizationSkillReferences = {
  profiles: Array<{ id: string; revision: number }>;
  versions: Array<{ id: string; agentProfileId: string; version: number }>;
  totalProfiles: number; totalVersions: number;
};
