import { randomUUID } from "node:crypto";
import { ORGANIZATION_MODEL_LIMITS } from "@orbit/runtime-contracts";
import { runWithServiceTenant } from "@orbit/service-auth";
import { expect, it, vi } from "vitest";
import { CsvSandbox } from "../../../../src/services/agent-space/csv-sandbox.js";
import { AgentSpaceExecutionService } from "../../../../src/services/agent-space/agent-space-execution.js";

it("个人文本使用本人上下文与有限历史，未配置 CSV 容器也能执行", async () => {
  const generateText = vi.fn(async () => ({ text: "回复" }));
  const service = new AgentSpaceExecutionService({ generateText }, undefined);
  const signal = new AbortController().signal;
  const tenant = { issuer: "https://issuer.example", tenantId: "personal:account", subject: "owner" };
  const input = { runId: randomUUID(), reference: `org-connection:${randomUUID()}`, messages: [
    { role: "user", content: "旧问题".repeat(1300) }, { role: "assistant", content: "旧回答" },
    { role: "user", content: "最新问题" },
  ] };
  await expect(service.chat(input, signal)).rejects.toThrow("SPACE_INPUT_INVALID");
  await expect(runWithServiceTenant({ ...tenant, tenantId: "organization" }, () => service.chat(input, signal))).rejects.toThrow("SPACE_INPUT_INVALID");
  await expect(runWithServiceTenant(tenant, () => service.chat({ ...input, messages: [{ role: "system", content: "malformed role" }] }, signal))).rejects.toThrow("SPACE_INPUT_INVALID");
  await expect(runWithServiceTenant(tenant, () => service.chat(input, signal))).resolves.toEqual({ text: "回复" });
  expect(generateText).toHaveBeenCalledTimes(1);
  expect(generateText).toHaveBeenCalledWith(expect.objectContaining({ reference: input.reference, signal, messages: [{ role: "user", content: "最新问题" }] }));
  expect(Buffer.byteLength(input.messages[0].content)).toBeGreaterThan(ORGANIZATION_MODEL_LIMITS.promptBytes);
  await expect(runWithServiceTenant(tenant, () => service.run({}, signal))).rejects.toThrow("SPACE_RUNTIME_UNAVAILABLE");
});


it("组织 CSV 用签名租户的模型执行，模型只收到表头", async () => {
  const csv = "region,sales\nEast,10\n";
  const sandbox = new CsvSandbox(`sha256:${"0".repeat(64)}`, "runsc");
  vi.spyOn(sandbox, "run").mockResolvedValueOnce([["region", "sales"]]).mockResolvedValueOnce(csv);
  const generateText = vi.fn(async () => ({ text: '{"operation":"sum","group":"region","measure":"sales"}' }));
  const input = { runId: randomUUID(), reference: `org-connection:${randomUUID()}`, instructions: [], task: "按地区汇总", files: [{ id: randomUUID(), csv }] };
  const service = new AgentSpaceExecutionService({ generateText }, sandbox);
  const tenant = { issuer: "https://issuer.example", tenantId: "organization", subject: "runner" };
  await expect(runWithServiceTenant(tenant, () => service.run(input, new AbortController().signal))).resolves.toEqual({ csv });
  expect(generateText).toHaveBeenCalledTimes(1);
  expect(generateText).toHaveBeenCalledWith(expect.objectContaining({
    reference: input.reference,
    messages: [{ role: "user", content: JSON.stringify({ instructions: [], task: input.task, columns: [["region", "sales"]] }) }],
  }));
});
