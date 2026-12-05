import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "../../api/index";
import { groupSessionResources } from "../../features/chat/lib/session-resources";
import { AnimatedSidebarProvider } from "../beui/components/motion/animated-sidebar";
import { AppSidebar } from "./AppSidebar";

function renderSidebar(sessionGroups = groupSessionResources([], {}, false), activeSessionId: string | null = null) {
  return renderToStaticMarkup(
    <AnimatedSidebarProvider>
      <AppSidebar
        view={activeSessionId ? "chat" : "agent"}
        settingsSection="profile"
        health={{ ok: true, connected: true, bffStatus: "ok", agentStatus: "ok" }}
        sessionGroups={sessionGroups}
        activeSessionId={activeSessionId}
        profile={{ displayName: "本地用户", description: "" }}
        theme="dark"
        onThemeToggle={vi.fn()}
        onNavigate={vi.fn()}
        onOpenSettings={vi.fn()}
        onSelectSession={vi.fn()}
      />
    </AnimatedSidebarProvider>,
  );
}

describe("AppSidebar", () => {
  it("显示 Orbit 的工作台入口与独立的会话空状态", () => {
    const markup = renderSidebar();
    for (const label of ["Agent", "对话", "工作流", "技能", "设置", "模型配置"]) {
      expect(markup).toContain(`>${label}</span>`);
    }
    expect(markup).toContain('aria-current="page"');
    expect(markup).toContain("还没有会话");
  });

  it("展开当前 Agent 分组，选中历史会话并保留本地名称", () => {
    const session = {
      id: "session-a",
      createdAt: null,
      updatedAt: null,
      busy: false,
      messageCount: 1,
      rounds: null,
      agent: { id: "agent-a", name: "编辑助手", skills: [] },
    } satisfies SessionSummary;
    const groups = groupSessionResources(
      [{ ...session, id: "session-b", agent: null }, session],
      { [session.id]: { title: "审阅第二版" } },
      false,
    );
    const markup = renderSidebar(groups, session.id);
    expect(markup).toContain('role="tree" aria-label="历史会话"');
    expect(markup).toContain("编辑助手");
    expect(markup).toContain("审阅第二版");
    expect(markup).toContain('aria-level="2" aria-selected="true" tabindex="0" draggable="false"');
    expect(markup).not.toContain("会话 session-");
  });
});
