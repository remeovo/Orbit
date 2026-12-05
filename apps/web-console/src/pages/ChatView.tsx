import { MessageBubble, MessageBubbleContent } from "../components/beui/components/agents/message-bubble";
import { MessageScroller } from "../components/beui/components/agents/message-scroller";
import { PromptInput } from "../components/beui/components/agents/prompt-input";
import { MessageBody } from "../features/chat/components/MessageBody";
import { Button } from "../components/beui/components/motion/button/base";
import { ErrorNotice } from "../components/feedback/ErrorNotice";
import { BrandMark } from "../components/BrandMark";
import type { KeyboardEvent, RefObject } from "react";
import { Plus } from "lucide-react";
import type { AgentProfile, ChatMessage, HealthStatus, SessionDetail } from "../api/index";
import { streamLabel } from "../features/chat/lib/chat-format";

function messageAvatar(message: ChatMessage): { cls: string; text: string; name: string } {
  if (message.role === "user") {
    return { cls: "msg-av u", text: "你", name: "你" };
  }
  const isSub = message.name && message.name !== "streaming" && message.name !== "Orbit";
  if (isSub) {
    return { cls: "msg-av sub", text: (message.name ?? "S").slice(0, 1), name: message.name ?? "子代理" };
  }
  return { cls: "msg-av a", text: "O", name: "Orbit" };
}

export function ChatView({
  activeAgent,
  activeSession,
  activeSessionId,
  messages,
  draft,
  isBusy,
  sessionSwitchLocked,
  error,
  streamState,
  health,
  textareaRef,
  onDraftChange,
  onSend,
  onComposerKeyDown,
  onCreateSession,
  onBootstrap,
}: {
  activeAgent: AgentProfile | null;
  activeSession: SessionDetail | null;
  activeSessionId: string | null;
  messages: ChatMessage[];
  draft: string;
  isBusy: boolean;
  sessionSwitchLocked: boolean;
  error: string | null;
  streamState: "connecting" | "connected" | "disconnected";
  health: HealthStatus | null;
  textareaRef: RefObject<HTMLTextAreaElement>;
  onDraftChange: (value: string) => void;
  onSend: () => void;
  onComposerKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onCreateSession: () => void;
  onBootstrap: () => void;
}) {
  const boundSkills = activeSession?.agent?.skills ?? [];
  const streamTone = streamState === "connected" ? "ok" : "warn";

  return (
    <section className="view-pad" data-view="chat">
      {error ? <ErrorNotice message={error} onRetry={onBootstrap} /> : null}

      <div className="chat">
        <MessageScroller
          key={activeSessionId ?? "empty"}
          label="会话消息"
          busy={isBusy}
          viewportProps={{ tabIndex: 0 }}
          className="workspace-transcript"
          contentClassName="thread"
          labels={{ jumpToLatest: "跳到最新消息" }}
        >
          {!activeSessionId ? (
            <div className="chat-empty">
              <h1 className="h2">开始对话</h1>
              <p className="sub">新建会话，与 {activeAgent?.name ?? "Orbit"} 对话。</p>
              <Button type="button" className="btn btn-primary" variant="primary" size="md" disabled={sessionSwitchLocked} onClick={onCreateSession}>
                <Plus aria-hidden="true" /> 新建会话
              </Button>
            </div>
          ) : !activeSession ? (
            error ? null : <p className="chat-empty sub" role="status">正在读取会话…</p>
          ) : messages.length === 0 ? (
            <div className="chat-empty">
              <h1 className="h2">开始对话</h1>
              <p className="sub">发送第一条消息，与 {activeSession.agent?.name ?? "Orbit"} 对话。</p>
            </div>
          ) : (
            messages.map((message, index) => {
              if (message.role === "tool") {
                return (
                  <div className="tool" key={`tool-${index}`}>
                    <div className="tool-h">
                      <span className="nm">{message.name ?? "工具调用"}</span>
                      <span className="st">
                        <span className="d" /> 完成
                      </span>
                    </div>
                    <div className="tool-b">{message.content}</div>
                  </div>
                );
              }

              const av = messageAvatar(message);
              const isSubEmpty = av.cls === "msg-av sub" && !message.content?.trim();
              if (isSubEmpty) {
                return (
                  <div className="handoff" key={`handoff-${index}`}>
                    <div className={av.cls}>{av.text}</div>
                    <div>
                      <div className="who">已委派 {av.name} 子代理接管</div>
                      <div className="desc">{message.content?.trim() || "已接管任务，正在并行编排执行。"}</div>
                    </div>
                  </div>
                );
              }

              const isStreamingPlaceholder =
                message.role === "assistant" && message.name === "streaming" && !message.content?.trim() && isBusy;
              const showNameTag =
                message.name && message.name !== "streaming" && message.name !== "Orbit" ? (
                  <span className="t">{message.name}</span>
                ) : null;

              return (
                <div className="msg" key={`${message.role}-${index}`}>
                  <div className={av.cls}>{av.name === "Orbit" ? <BrandMark size={18} aria-hidden="true" /> : av.text}</div>
                  <div className="msg-body">
                    <div className="msg-name">
                      {av.name}
                      {showNameTag}
                    </div>
                    {isStreamingPlaceholder ? (
                      <div className="typing">
                        <i />
                        <i />
                        <i />
                      </div>
                    ) : (
                      <MessageBubble variant={message.role === "user" ? "soft" : "ghost"}>
                        <MessageBubbleContent className="workspace-message"><MessageBody message={message} /></MessageBubbleContent>
                      </MessageBubble>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </MessageScroller>

        <div className="workspace-chat-details">
          <div className="side-card">
            <div className="side-h">会话信息</div>
            <div className="kv">
              <span className="k">Agent</span>
              <span className="v">{activeSession?.agent?.name ?? "—"}</span>
            </div>
            <div className="kv">
              <span className="k">模型</span>
              <span className="v">{"由运行时配置"}</span>
            </div>
            <div className="kv">
              <span className="k">运行时</span>
              <span className="v">{health?.ok ? "local · online" : "offline"}</span>
            </div>
            <div className="kv">
              <span className="k">消息</span>
              <span className="v">{messages.length}</span>
            </div>
          </div>

          <div className="side-card">
            <div className="side-h">已绑定技能</div>
            <div className="mini-list">
              {boundSkills.length === 0 ? (
                <div className="mini" style={{ color: "var(--text-muted)" }}>
                  未绑定技能
                </div>
              ) : (
                boundSkills.map(({ skillId, version }) => (
                  <div className="mini" key={skillId}>
                    <span className="d" />
                    {skillId} · {version}
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="side-card">
            <div className="side-h">运行时预检</div>
            <div className="mini-list">
              <div className="mini">
                <span className="d" />
                {boundSkills.length} 项绑定技能
              </div>
              <div className="mini">
                <span className="d" />
                工具权限以实际运行结果为准
              </div>
              <div
                className="mini"
                style={streamTone === "ok" ? undefined : { color: "var(--warn)" }}
              >
                <span
                  className="d"
                  style={{ background: streamTone === "ok" ? "var(--accent)" : "var(--warn)" }}
                />
                {streamLabel(streamState)}
              </div>
            </div>
          </div>
        </div>
      </div>

      <PromptInput
        className="workspace-prompt"
        inputRef={textareaRef}
        value={draft}
        onValueChange={onDraftChange}
        onKeyDown={onComposerKeyDown}
        onSubmit={onSend}
        aria-label="消息"
        placeholder={activeSession ? `给 ${activeSession.agent?.name ?? "Orbit"} 发消息…` : "先打开一个会话…"}
        disabled={!activeSession || isBusy || sessionSwitchLocked}
        minRows={1}
        labels={{ send: "发送" }}
      />
    </section>
  );
}
