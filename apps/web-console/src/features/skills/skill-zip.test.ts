import { BlobWriter, TextReader, ZipWriter } from "@zip.js/zip.js";
import { expect, it } from "vitest";
import { readSkillZip, writeSkillZip } from "./skill-zip";

const skill = { path: "SKILL.md", content: "---\nname: shipment-guide\ndescription: >-\n  Use consistent\n  shipping terms.\n---\nUse shipment.\n" };

async function zip(paths: { path: string; content: string; unixMode?: number }[]) {
  const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false, level: 0 });
  for (const { path, content, unixMode } of paths) await writer.add(path, new TextReader(content), { unixMode });
  return writer.close();
}

it("imports a standard folder without Orbit metadata and round-trips all its text", async () => {
  const files = [skill, { path: "references/terms.txt", content: "出货 → shipment\r\n" }, { path: "LICENSE.txt", content: "Terms" }];
  const actual = await readSkillZip(await writeSkillZip("shipment-guide", files));
  expect(actual).toEqual({ id: "shipment-guide", description: "Use consistent shipping terms.", files });
});

it("retains a UTF-8 BOM and CRLF while reading standard YAML metadata", async () => {
  const files = [{ ...skill, content: `\uFEFF${skill.content.replaceAll("\n", "\r\n")}` }];
  const result = await readSkillZip(await writeSkillZip("shipment-guide", files));
  expect(result).toMatchObject({ description: "Use consistent shipping terms.", files });
});

it("exports the largest supported local text package as an importable ZIP", async () => {
  const metadata = { path: "skill.json", content: JSON.stringify({ id: "shipment-guide", name: "Shipment", version: "1.0.0" }) };
  const files = [skill, metadata, ...Array.from({ length: 8 }, (_, index) => ({ path: `references/${index}.txt`,
    content: "x".repeat(128 * 1024 - (index === 7 ? skill.content.length + metadata.content.length : 0)) }))];
  const archive = await writeSkillZip("shipment-guide", files);
  expect((await readSkillZip(archive)).files).toEqual(files);
});

it("round-trips an existing Orbit ID and path at their supported lengths", async () => {
  const id = "a".repeat(80);
  const files = [
    { ...skill, content: skill.content.replace("shipment-guide", id) },
    { path: `${"a".repeat(156)}.txt`, content: "Reference" },
  ];
  expect((await readSkillZip(await writeSkillZip(id, files))).files).toEqual(files);
});

it("rejects incompatible or ambiguous archives as a whole", async () => {
  for (const extra of [
    { path: "skills/../notes.txt", content: "" },
    { path: "skills/scripts/task.py", content: "" },
    { path: "skills/Notes.txt", content: "", unixMode: 0o120777 },
    { path: "skills/reference.txt", content: "a".repeat(128 * 1024 + 1) },
    { path: "other/SKILL.md", content: skill.content },
  ]) {
    await expect(readSkillZip(await zip([{ ...skill, path: "skills/SKILL.md" }, extra]))).rejects.toThrow();
  }
  await expect(readSkillZip(await zip([skill, { path: "x.txt", content: "" }, { path: "X.txt", content: "" }]))).rejects.toThrow(/重复/);
  await expect(readSkillZip(new Blob(["not a zip"]))).rejects.toThrow(/ZIP/);
});
