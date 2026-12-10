import { beforeEach, expect, it, vi } from "vitest";
import { fetchModelConnections } from "./model-connections";
import { fetchAgentTools } from "./agents";
import { requestJson } from "./client";
vi.mock("./client", async original => ({ ...await original<typeof import("./client")>(), requestJson: vi.fn() }));
beforeEach(() => vi.resetAllMocks());
it("缺字段或畸形模型目录在接口边界报错，不流入组件触发 map 异常", async () => {
  for (const value of [{}, { connections: [], configuredModels: null }, { connections: [null], configuredModels: [], defaultModel: "" }]) {
    vi.mocked(requestJson).mockResolvedValue(value);
    await expect(fetchModelConnections()).rejects.toThrow(/模型目录/);
  }
});
it("工具目录必须包含真实列表，不能把缺失或畸形工具作为授权选项", async () => {
  for (const value of [{}, { tools: null }, { tools: [{}] }]) {
    vi.mocked(requestJson).mockResolvedValue(value);
    await expect(fetchAgentTools()).rejects.toThrow(/工具目录/);
  }
});
it("合法空目录和正常条目保持原值", async () => {
  const catalog = { connections: [], configuredModels: [], defaultModel: "", deletedConnections: [] };
  vi.mocked(requestJson).mockResolvedValue(catalog);
  expect(await fetchModelConnections()).toEqual(catalog);
  vi.mocked(requestJson).mockResolvedValue({ tools: [{ name: "read_file", description: "读取文件" }] });
  expect(await fetchAgentTools()).toEqual([{ name: "read_file", description: "读取文件" }]);
});
