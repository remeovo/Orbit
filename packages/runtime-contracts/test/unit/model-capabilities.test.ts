import { expect, it } from "vitest";
import { parseModelCapabilities, builderModelBlockedReason } from "../../src/index.js";
it("未知能力可尝试但不声明支持，明确不支持和过小容量在发送前阻断", () => {
  expect(builderModelBlockedReason({ tools: "unknown", configuration: "ready" })).toBeUndefined();
  expect(builderModelBlockedReason({ tools: "unsupported", configuration: "ready" })).toContain("工具调用");
  expect(builderModelBlockedReason({ tools: "supported", configuration: "ready", contextWindowTokens: 4096 })).toContain("8192");
  expect(builderModelBlockedReason({ tools: "unknown", configuration: "invalid", reason: "配置有误" })).toBe("配置有误");
});
it("非法能力元数据不能悄悄视为可用，不接收正文密钥", () => {
  const base = { tools: "unknown", configuration: "ready" };
  expect(parseModelCapabilities(base)).toEqual(base);
  for (const value of [null, { ...base, tools: true }, { ...base, configuration: "online" }, { ...base, contextWindowTokens: 0 }, { ...base, contextWindowTokens: "16000" }, { ...base, contextWindowTokens: 4.5 }, { ...base, apiKey: "secret" }, { ...base, configuration: "invalid" }]) expect(() => parseModelCapabilities(value)).toThrow();
});
