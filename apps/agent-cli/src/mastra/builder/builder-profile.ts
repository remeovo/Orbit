import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseBuilderProfile } from "@orbit/runtime-contracts";
import { loadSkill, toPromptSkillBlocks } from "../../skills/loader.js";
import { BUILDER_IDENTITY, BUILDER_IDENTITY_VERSION } from "./builder-identity.js";

/** 加载固定产品 Skill；只做文本注入，不展开 shell/目录变量或读取用户同名技能。 */
export function loadBuilderProfile(root = process.env.ORBIT_BUILTIN_SKILLS_ROOT ?? fileURLToPath(new URL("../../../../../skills", import.meta.url))) {
  const directory = join(root, "agent-authoring");
  const manifest: unknown = JSON.parse(readFileSync(join(directory, "skill.json"), "utf8"));
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) || !("id" in manifest) || manifest.id !== "agent-authoring"
    || !("version" in manifest) || typeof manifest.version !== "string" || !/^\d+\.\d+\.\d+$/.test(manifest.version)
    || !("entry" in manifest) || manifest.entry !== "SKILL.md") throw new Error("内置配置 Skill 清单无效。");
  const skill = loadSkill("agent-authoring", { cwd: directory, roots: [directory] });
  if (!skill || realpathSync(skill.path) !== realpathSync(join(directory, "SKILL.md")) || !skill.content.trim()
    || skill.allowedTools.length || skill.model || skill.pathPatterns.length || /!`|\$\{|\$ARGUMENTS|\$\d/.test(skill.content)) throw new Error("内置配置 Skill 必须为独立的纯文本方法。");
  // 固定 cwd 消除部署路径对 source 元数据的影响；哈希只对应实际注入的文本。
  const skillBlocks = toPromptSkillBlocks([{ ...skill, baseDir: "builtin:agent-authoring", sourceType: "local" }]);
  const hash = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
  const identity = { id: "orbit-builder", version: BUILDER_IDENTITY_VERSION, contentHash: hash(BUILDER_IDENTITY) };
  const method = { id: "agent-authoring", version: manifest.version, contentHash: hash(JSON.stringify(skillBlocks)) };
  const profile = parseBuilderProfile({ identity, skill: method, fingerprint: hash(JSON.stringify({ identity, skill: method })) });
  return { identity: BUILDER_IDENTITY, skillBlocks, profile };
}
