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
