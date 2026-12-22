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

/** 许可文件随包转移，模型调用时无需加载。 */
export function isSkillLicensePath(path: string): boolean {
  return /^(LICENSE|NOTICE)(\.(md|txt))?$/i.test(path);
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

/** 显式版本生命周期命令；撤回不可恢复，回收保留身份墓碑。 */
export type OrganizationSkillTransition = "disable" | "restore" | "withdraw" | "reclaim";
/** 引用结果有界返回，总数用于展示并阻止错误回收。 */
export type OrganizationSkillReferences = {
  profiles: Array<{ id: string; revision: number }>;
  versions: Array<{ id: string; agentProfileId: string; version: number }>;
  totalProfiles: number; totalVersions: number;
};
