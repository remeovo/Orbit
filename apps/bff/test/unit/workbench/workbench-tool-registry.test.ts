import { WORKBENCH_MODEL_TOOLS } from "@orbit/runtime-contracts";
import { expect, it, vi } from "vitest";
import { WorkbenchToolRegistry } from "../../../src/workbench/workbench-tool-registry.js";

it("拒绝重复注册、缺少共享定义和缺少处理器的装配", () => {
  const definition = { definitions: WORKBENCH_MODEL_TOOLS, execute: vi.fn() };
  expect(() => new WorkbenchToolRegistry([definition, definition])).toThrow("主助手工具重复注册：list_models");
  // 从 JavaScript 或错误的启动配置传入的值也应在装配时失败。
  expect(() => new WorkbenchToolRegistry([{ ...definition, definitions: { list_models: undefined } }])).toThrow("缺少共享工具定义：list_models");
  // @ts-expect-error 验证运行时缺少处理器的错误
  expect(() => new WorkbenchToolRegistry([{ definitions: WORKBENCH_MODEL_TOOLS }])).toThrow("缺少主助手工具处理器：list_models");
});
