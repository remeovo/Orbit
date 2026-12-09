import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentBuilderProfile } from "./AgentBuilderProfile";
import type { useAgentBuilder } from "./use-agent-builder";
const profile = { identity: { id: "orbit-builder", version: "1.0.0", contentHash: "a".repeat(64) }, skill: { id: "agent-authoring", version: "1.1.0", contentHash: "b".repeat(64) }, fingerprint: "c".repeat(64) };
function render(extra = {}) { return renderToStaticMarkup(<AgentBuilderProfile builder={{ session: null, availableProfile: profile, profileError: "", needsProfileReview: false, reload: vi.fn(), ...extra } as unknown as ReturnType<typeof useAgentBuilder>} />); }
it("版本详情默认折叠，不把可用版本标记成旧会话的执行版本", () => {
  const html = render(); expect(html).toContain("当前可用身份"); expect(html).toContain("待采用"); expect(html).toContain("<details>"); expect(html).not.toContain("<details open"); expect(html).not.toContain("采用当前版本");
  expect(render({ session: { profile } })).toContain("会话身份");
});
it("版本变化或旧历史需要确认时提供采用入口，目录故障保留刷新入口", () => {
  expect(render({ needsProfileReview: true })).toContain("采用当前版本");
  expect(render({ availableProfile: null, profileError: "无法读取助手版本" })).toContain("刷新版本");
  expect(render({ availableProfile: null })).toBe("");
});
