import { expect, it } from "vitest";
import { formatOrganizationSkillInstruction, measureOrganizationAgentContext, ORGANIZATION_INSTRUCTION_SEPARATOR } from "../../src/index.js";

it("组织 Agent 的字节计量与实际拼接文本一致，跳过元数据和许可文件", () => {
  const skill = { reference: "org-skill:example", version: "1.0.0", packageSha256: "a".repeat(64) };
  const pack = { files: [
    { path: "SKILL.md", content: "术语 📝" },
    { path: "references/guide.txt", content: "按顺序核对。" },
    { path: "permissions.json", content: '{"permissions":[]}' },
    { path: "skill.json", content: '{"name":"metadata"}' },
    { path: "LICENSE", content: "License text" },
  ] };
  const first = formatOrganizationSkillInstruction(skill, pack);
  const second = formatOrganizationSkillInstruction({ ...skill, version: "2.0.0" }, pack);
  expect(first).toContain("File: SKILL.md\n术语 📝\n\nFile: references/guide.txt\n按顺序核对。");
  expect(first).not.toMatch(/permissions\.json|skill\.json|License text/);
  const duties = "\n职责 😀 ";
  expect(measureOrganizationAgentContext(duties, [Buffer.byteLength(first), Buffer.byteLength(second)])).toEqual({
    skillBytes: Buffer.byteLength([first, second].join(ORGANIZATION_INSTRUCTION_SEPARATOR)),
    fixedBytes: Buffer.byteLength([duties.trim(), first, second].join(ORGANIZATION_INSTRUCTION_SEPARATOR)),
  });
  expect(measureOrganizationAgentContext(duties, [])).toEqual({ skillBytes: 0, fixedBytes: Buffer.byteLength(duties.trim()) });
});
