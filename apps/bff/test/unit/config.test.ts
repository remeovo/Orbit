import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveSkillHubDataRoot, resolveSkillRegistryAdminToken, resolveWorkflowDataRoot } from "../../src/config.js";

describe("bff config", () => {
  it("生产环境拒绝缺失或默认的 Registry 管理凭据", () => {
    expect(() => resolveSkillRegistryAdminToken({ NODE_ENV: "production" })).toThrow(/SKILL_REGISTRY_ADMIN_TOKEN/);
    expect(() => resolveSkillRegistryAdminToken({ NODE_ENV: "production", SKILL_REGISTRY_ADMIN_TOKEN: "local-dev-skill-registry-admin-token" })).toThrow();
    expect(resolveSkillRegistryAdminToken({ NODE_ENV: "production", SKILL_REGISTRY_ADMIN_TOKEN: "deployment-secret" })).toBe("deployment-secret");
  });

  it("resolves the shared SkillHub data root from environment", () => {
    expect(resolveSkillHubDataRoot({ SKILLHUB_DATA_ROOT: " /var/lib/skillhub " }, "/repo/apps/bff")).toBe(
      "/var/lib/skillhub",
    );
  });

  it("uses a deterministic local SkillHub data root by default", () => {
    expect(resolveSkillHubDataRoot({}, "/repo/apps/bff")).toBe(join("/repo/apps/bff", ".data", "skills"));
  });
});

it("优先使用正式路径，只有旧库存在时继续使用旧库", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "orbit-workflow-root-"));
  try {
    const current = join(cwd, ".data", "workflows");
    const legacy = join(cwd, ".data", "sops");
    await mkdir(legacy, { recursive: true });
    await writeFile(join(legacy, "workflows.sqlite"), "");
    expect(resolveWorkflowDataRoot({ SOP_DATA_ROOT: legacy }, cwd)).toBe(legacy);
    expect(resolveWorkflowDataRoot({}, cwd)).toBe(legacy);
    await mkdir(current, { recursive: true });
    await writeFile(join(current, "workflows.sqlite"), "");
    expect(resolveWorkflowDataRoot({ SOP_DATA_ROOT: legacy }, cwd)).toBe(current);
    expect(resolveWorkflowDataRoot({ WORKFLOW_DATA_ROOT: "/configured" }, cwd)).toBe("/configured");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});
