import { beforeEach, expect, it, vi } from "vitest";
import { useSkills } from "./use-skills";
import { uploadSkillPackage } from "../../../api/index";

const hooks = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0 }));
vi.mock("react", () => ({
  useState: (initial: unknown) => { const i=hooks.cursor++;if (!(i in hooks.values)) hooks.values[i]=initial;return [hooks.values[i], (v: unknown) => { hooks.values[i]=typeof v === "function" ? v(hooks.values[i]) : v; }]; },
  useRef: (value: unknown) => ({ current: value }),
  useMemo: (read: () => unknown) => read(),
}));
vi.mock("../../../api/index", async original => ({ ...await original<typeof import("../../../api/index")>(), uploadSkillPackage: vi.fn() }));
beforeEach(() => { hooks.values=[];hooks.cursor=0;vi.clearAllMocks(); });

it("上传失败向表单返回失败，不能将请求当作成功并丢失输入", async () => {
  const error = new Error("Registry unavailable");
  vi.mocked(uploadSkillPackage).mockRejectedValue(error);
  const report = vi.fn();
  await expect(useSkills(report).handleUploadSkillPackage({ files: [{ path: "SKILL.md", content: "skill" }] })).rejects.toThrow("Registry unavailable");
  expect(report).toHaveBeenCalled();
});
