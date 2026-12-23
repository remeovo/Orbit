import { parseDocument } from "yaml";

/** 读取说明型技能的标准 YAML 名称和描述，保留调用方手里的原始文件。 */
export function readSkillFrontmatter(content: string) {
  const match = /^\uFEFF?---[\t ]*\r?\n([\s\S]*?)\r?\n---[\t ]*(?:\r?\n|$)/.exec(content);
  if (!match) return undefined;
  const document = parseDocument(match[1], { schema: "failsafe" });
  if (document.errors.length) return undefined;
  const name = document.get("name");
  const description = document.get("description");
  return {
    name: typeof name === "string" ? name.trim() : "",
    description: typeof description === "string" ? description.trim() : "",
  };
}
