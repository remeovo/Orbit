import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { ModelCatalog } from "../../../../src/mastra/models/model-catalog.js";
import { ModelConnectionStore } from "../../../../src/services/model-connection-store.js";
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function catalog() {
  const root = mkdtempSync(join(tmpdir(), "orbit-model-capabilities-")); roots.push(root);
  return new ModelCatalog({ connections: new ModelConnectionStore(root), env: { MODEL_ID: "writer" }, config: { providers: { local: { provider: "openai-compatible", baseUrl: "http://127.0.0.1:9999/v1" } }, models: { writer: { provider: "local", modelId: "writer", supportsTools: false, contextWindowTokens: 8192 }, capable: { provider: "local", modelId: "tool", supportsTools: true, contextWindowTokens: 64000 } } } });
}
it("连接/别名/默认模型使用同一能力投影，未知不当成支持，目录不返回密钥", () => {
  const models = catalog();
  const connection = models.createConnection({ name: "QA", provider: "openai-compatible", modelId: "test", baseUrl: "https://example.com/v1", apiKey: "secret-for-test", supportsTools: true, contextWindowTokens: 32000 });
  expect(models.describe(connection.reference)).toMatchObject({ tools: "supported", contextWindowTokens: 32000, configuration: "ready" });
  expect(models.describe("writer")).toMatchObject({ tools: "unsupported", contextWindowTokens: 8192 });
  expect(models.describe("local/unknown").tools).toBe("unknown");
  expect(models.listConnections().modelCapabilities?.find(item => item.reference === connection.reference)?.capabilities).toEqual(models.describe(connection.reference));
  expect(JSON.stringify(models.listConnections())).not.toContain("secret-for-test");
  expect(() => models.resolve("writer", { tools: true })).toThrow("工具");
});
it("错误连接可见且明确不可用，不把凭据/路径写入能力错误", () => {
  const models = catalog();
  expect(models.describe("anthropic/unknown")).toMatchObject({ configuration: "invalid", reason: "模型连接无法解析，请检查供应商、地址和凭据。" });
  expect(models.describe("netlify/unknown").configuration).toBe("invalid");
  expect(models.describe("unset-model").configuration).toBe("invalid");
  expect(JSON.stringify(models.describe("bad-secret/model"))).not.toContain("bad-secret");
});
it("能力配置按修订固定，编辑只影响新引用，错误容量和额外字段不能落库", () => {
  const models = catalog(); const input = { name: "QA", provider: "openai-compatible", modelId: "test", baseUrl: "https://example.com/v1", supportsTools: false, contextWindowTokens: 8192 };
  const original = models.createConnection(input);
  const revised = models.updateConnection(original.id, { ...input, reference: original.reference, supportsTools: true, contextWindowTokens: 64000 });
  expect(models.resolve(original.reference).supportsTools).toBe(false); expect(models.resolve(revised.reference).supportsTools).toBe(true);
  expect(() => models.resolve(original.reference, { tools: true })).toThrow();
  for (const contextWindowTokens of [0, -1, 8.5, "16000", 100000001]) expect(() => models.createConnection({ ...input, contextWindowTokens })).toThrow();
  expect(() => models.createConnection({ ...input, supportsTools: "yes" })).toThrow();
});
