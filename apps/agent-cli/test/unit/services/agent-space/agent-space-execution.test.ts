import { randomUUID } from "node:crypto";
import { ORGANIZATION_MODEL_LIMITS } from "@orbit/runtime-contracts";
import { runWithServiceTenant } from "@orbit/service-auth";
import { expect, it, vi } from "vitest";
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
