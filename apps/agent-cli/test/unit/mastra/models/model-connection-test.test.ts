import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { ModelConnectionTest } from "../../../../src/mastra/models/model-connection-test.js";
import { ModelCatalog } from "../../../../src/mastra/models/model-catalog.js";
import { ModelConnectionStore } from "../../../../src/services/model-connection-store.js";
import { startModelProvider } from "../../../fixtures/model-provider.js";

it("连接探测必须显式触发且匹配当前引用，最多单次无工具请求，结果与失败不返回凭据正文", async () => {
  const root = mkdtempSync(join(tmpdir(), "orbit-model-test-")), provider = await startModelProvider({ textOnly: true, text: () => "OK" });
  try {
    const catalog = new ModelCatalog({ env: {}, connections: new ModelConnectionStore(root) });
    const first = catalog.createConnection({ name: "QA", provider: "openai-compatible", modelId: "test", baseUrl: provider.baseUrl, apiKey: "secret-test-only" });
    const tester = new ModelConnectionTest(catalog), signal = new AbortController().signal;
    expect(provider.requests).toHaveLength(0);
    await expect(tester.test(first.id, { reference: "wrong" }, signal)).rejects.toMatchObject({ statusCode: 409 });
    await expect(tester.test(first.id, { reference: first.reference, apiKey: "bad" }, signal)).rejects.toMatchObject({ statusCode: 400 });
    const result = await tester.test(first.id, { reference: first.reference }, signal);
    expect(result).toMatchObject({ ok: true, modelId: "test" }); expect(Object.keys(result).sort()).toEqual(["durationMs", "modelId", "ok"]);
    expect(provider.requests).toHaveLength(1); expect(provider.requests[0]!.body.tools ?? []).toHaveLength(0); expect(provider.requests[0]!.body.max_tokens ?? provider.requests[0]!.body.max_completion_tokens).toBe(128);
    const revised = catalog.updateConnection(first.id, { reference: first.reference, name: "QA2", provider: "openai-compatible", modelId: "test", baseUrl: provider.baseUrl });
    await expect(tester.test(first.id, { reference: first.reference }, signal)).rejects.toMatchObject({ statusCode: 409 });
    provider.state.statusCode = 401; provider.state.errorMessage = "secret-test-only private provider response";
    await expect(tester.test(first.id, { reference: revised.reference }, signal)).rejects.toMatchObject({ message: "模型连接测试失败，请检查地址、模型名称、凭据及额度。" });
    expect(provider.requests).toHaveLength(2);
    provider.state.statusCode = 200; provider.state.hold = true;
    const cancel = new AbortController(), pending = tester.test(first.id, { reference: revised.reference }, cancel.signal);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(3));
    await expect(tester.test(first.id, { reference: revised.reference }, signal)).rejects.toMatchObject({ code: "MODEL_CONNECTION_BUSY" });
    cancel.abort(); await expect(pending).rejects.toMatchObject({ code: "MODEL_CONNECTION_TEST_TIMEOUT" });
  } finally { await provider.close(); rmSync(root, { recursive: true, force: true }); }
}, 20000);
