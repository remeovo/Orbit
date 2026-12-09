import { expect, it } from "vitest";
import { parseBuilderProfile, sameBuilderProfile, parseAgentBuilderResult, parseAgentBuilderTurn, readAgentBuilderEvents } from "../../src/index.js";
const profile = { identity: { id: "orbit-builder" as const, version: "1.0.0", contentHash: "a".repeat(64) }, skill: { id: "agent-authoring" as const, version: "1.1.0", contentHash: "b".repeat(64) }, fingerprint: "c".repeat(64) };
it("校验完整版本快照，不能靠相同指纹隐藏字段或同版本内容变化", () => {
  expect(parseBuilderProfile(profile)).toEqual(profile); expect(sameBuilderProfile(profile, structuredClone(profile))).toBe(true);
  expect(sameBuilderProfile(profile, { ...profile, skill: { ...profile.skill, contentHash: "d".repeat(64) } })).toBe(false);
  for (const invalid of [null, {}, { ...profile, extra: true }, { ...profile, fingerprint: "abc" }, { ...profile, identity: { ...profile.identity, id: "business-agent" } }, { ...profile, skill: { ...profile.skill, version: "latest" } }, { ...profile, skill: { ...profile.skill, apiKey: "secret" } }]) expect(() => parseBuilderProfile(invalid)).toThrow();
});
it("NDJSON 与持久化结果和回合保留真实版本，旧记录没有版本仍可读取", async () => {
  const event = { type: "profile", profile };
  const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n")); controller.close(); } });
  const events = []; for await (const item of readAgentBuilderEvents(stream)) events.push(item);
  expect(events).toEqual([event]);
  const result = { text: "完成", plan: { name: "翻译", description: "", systemPrompt: "翻译", preferences: "", modelId: "qa", skillIds: [] }, operations: [], skillVersion: "agent-authoring@1.1.0" };
  expect(parseAgentBuilderResult({ ...result, profile }).profile).toEqual(profile);
  expect(parseAgentBuilderResult(result).profile).toBeUndefined();
  const turn = { id: "t1", sessionId: "s1", modelId: "qa", requestFingerprint: "d".repeat(64), baseRevision: 0, status: "failed", startedAt: 1, finishedAt: 2, error: { code: "BUILDER_PROFILE_CHANGED", message: "升级确认" } };
  expect(parseAgentBuilderTurn({ ...turn, profile }).profile).toEqual(profile);
});
