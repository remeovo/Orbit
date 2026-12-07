import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "../../api/index";
import { groupSessionResources } from "../../features/chat/lib/session-resources";
import { AnimatedSidebarProvider } from "../beui/components/motion/animated-sidebar";
import { AppSidebar } from "./AppSidebar";

function renderSidebar(sessionGroups = groupSessionResources([], {}, false), activeSessionId: string | null = null) {
  return renderToStaticMarkup(
    <AnimatedSidebarProvider labels={{ toggle: "切换侧栏" }}>
      <AppSidebar
        current="agent"
        theme="dark"
        onNavigate={vi.fn()}
        onSettings={vi.fn()}
        onThemeToggle={vi.fn()}
        newChatDisabled={false}
        sessionGroups={sessionGroups}
        activeSessionId={activeSessionId}
        onNewChat={vi.fn()}
        onSelectSession={vi.fn()}
      />
    </AnimatedSidebarProvider>,
  );
}

describe("AppSidebar", () => {
  it("显示 Orbit 的工作台入口与独立的会话空状态", () => {
    const markup = renderSidebar();
    for (const label of ["新聊天", "Agent", "Workflow", "Skills", "设置"]) {
      expect(markup).toContain(`aria-label="${label}"`);
      expect(markup).not.toContain(`>${label}</span>`);
    }
    expect(markup).toContain('aria-current="page"');
    expect(markup).toContain('aria-label="调整侧栏宽度"');
    expect(markup).not.toContain("模型配置");
    expect(markup).not.toContain("本地用户");
    const footer = markup.indexOf('aria-label="外观与设置"');
    expect(footer).toBeGreaterThan(markup.indexOf('aria-label="Skills"'));
    expect(markup.indexOf('aria-label="切换浅色主题"')).toBeGreaterThan(footer);
    expect(markup.indexOf('aria-label="设置"')).toBeGreaterThan(markup.indexOf('aria-label="切换浅色主题"'));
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
