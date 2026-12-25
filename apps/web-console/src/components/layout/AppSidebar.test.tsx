import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SpaceConversationTreeProps } from "../../features/agent-spaces/SpaceConversationTree";
import { AnimatedSidebarProvider } from "../beui/components/motion/animated-sidebar";
import { AppSidebar } from "./AppSidebar";

function renderSidebar({ conversations = [], spaces = [], assignments = {}, activeId = null }: {
  conversations?: SpaceConversationTreeProps["conversations"];
  spaces?: SpaceConversationTreeProps["directory"]["spaces"];
  assignments?: SpaceConversationTreeProps["directory"]["assignments"];
  activeId?: string | null;
} = {}) {
  return renderToStaticMarkup(
    <AnimatedSidebarProvider labels={{ toggle: "切换侧栏" }}>
      <AppSidebar current="agent" theme="dark" onNavigate={vi.fn()} onSettings={vi.fn()} onThemeToggle={vi.fn()}
        newChatDisabled={false} onSearch={vi.fn()} searchShortcut="⌘⇧K" activeSessionId={activeId} onNewChat={vi.fn()} onSelectSession={vi.fn()}
        spaceTree={{ conversations, activeWorkspaceId: activeId ? assignments[activeId] : undefined, onNewChat: vi.fn(), onPin: vi.fn(), onDelete: vi.fn(),
          directory: { spaces, assignments, ready: true, error: undefined, load: vi.fn(), create: vi.fn(), move: vi.fn(), assign: vi.fn(), forget: vi.fn() } }} />
    </AnimatedSidebarProvider>,
  );
}

describe("AppSidebar", () => {
  it("保留工作台入口，并在目录下方展示最近对话", () => {
    const markup = renderSidebar();
    for (const label of ["新聊天", "快速查找", "主页", "Agent", "Workflow", "Skills", "评测", "设置"]) {
      expect(markup).toContain(`aria-label="${label}"`);
    }
    expect(markup.indexOf('aria-label="主页"')).toBeLessThan(markup.indexOf('aria-label="Agent"'));
    expect(markup).toContain('aria-label="调整侧栏宽度"');
    expect(markup).toContain("还没有未归属的对话");
    expect(markup.indexOf(">工作区</h2>")).toBeLessThan(markup.indexOf(">最近</h2>"));
  });

  it("展开当前工作区，未绑定会话只显示在最近列表", () => {
    const markup = renderSidebar({
      spaces: [{ id: "space-a", name: "销售运营", role: "owner" }],
      conversations: [{ id: "session-b", kind: "file", label: "未归属对话" }, { id: "session-a", kind: "file", label: "本周环比" }],
      assignments: { "session-a": "space-a" }, activeId: "session-a",
    });
    const recent = markup.indexOf('aria-label="最近对话"');
    expect(markup.indexOf('aria-label="销售运营的对话"')).toBeLessThan(markup.indexOf("本周环比"));
    expect(markup.lastIndexOf("本周环比")).toBeLessThan(recent);
    expect(markup.indexOf("未归属对话")).toBeGreaterThan(recent);
    expect(markup).toContain('aria-current="page"');
  });
});
