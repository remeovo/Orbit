import { ArrowUp, Bot } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { MessageBubble, MessageBubbleContent } from "../../components/beui/components/agents/message-bubble";
import { Message, MessageContent, MessageHeader, MessageScroller, MessageTyping } from "../../components/beui/components/agents/message";
import { PromptInput } from "../../components/beui/components/agents/prompt-input";
import { Button } from "../../components/beui/components/motion/button/base";
import { AgentBuilderOperations } from "./AgentBuilderOperations";
import type { useAgentBuilder } from "./use-agent-builder";

/** 将搭建会话接到 BeUI 消息列表与输入区，方案操作跟随对应消息。 */
export function AgentBuilderChat({ builder, agentId }: { builder: ReturnType<typeof useAgentBuilder>; agentId?: string }) {
  return (
    <section className="ab-chat" id="ab-panel-chat" aria-label="搭建对话">
      <MessageScroller
        key={builder.session?.id ?? "new"}
        label="搭建消息"
        labels={{ jumpToLatest: "回到最新消息" }}
        className="ab-message-scroll"
        viewportClassName="ab-message-viewport"
        contentClassName="ab-messages"
        busy={builder.busy}
        smooth={false}
      >
        {!builder.session ? (
          <div className="ab-welcome">
            <span className="ab-welcome-icon"><Bot size={24} /></span>
            <h2>你想搭建什么 Agent？</h2>
            <p>说说它要帮你完成什么，我们逐步确定职责和偏好。</p>
            <Button variant="outline" size="sm" className="ab-suggestion" onClick={() => builder.setInput("我想做一个翻译助手，先帮我明确它的职责。")}>
              做一个保留专业术语的翻译助手 <ArrowUp size={14} />
            </Button>
            {agentId ? <p className="ab-plan-note">从当前卡片开始，直接描述想调整的地方。</p> : null}
          </div>
        ) : null}
        {builder.session && !builder.session.messages.length ? <div className="ab-intro"><Bot size={22} /><p>描述目标、输入和期望结果，我们一起完善配置。</p></div> : null}
        {builder.session?.messages.map(message => (
          <Message key={message.id} from={message.role} aria-label={message.role === "user" ? "你" : "搭建助手"}>
            <MessageContent>
              {message.role === "assistant" ? <MessageHeader>搭建助手</MessageHeader> : null}
              <MessageBubble variant={message.role === "user" ? "soft" : "ghost"}>
                <MessageBubbleContent>
                  {message.role === "assistant" ? <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown> : <p>{message.content}</p>}
                  {message.operations ? <AgentBuilderOperations operations={message.operations} before={message.planBefore} after={message.planAfter} /> : null}
                </MessageBubbleContent>
              </MessageBubble>
            </MessageContent>
          </Message>
        ))}
        {builder.pendingMessage ? (
          <Message from="user" aria-label="你"><MessageContent><MessageBubble variant="soft">
            <MessageBubbleContent>{builder.pendingMessage}</MessageBubbleContent>
          </MessageBubble></MessageContent></Message>
        ) : null}
        {builder.reply || builder.busy ? (
          <Message from="assistant" aria-label="搭建助手"><MessageContent><MessageHeader>搭建助手</MessageHeader>
            <MessageBubble variant="ghost"><MessageBubbleContent>
              {builder.reply ? <ReactMarkdown remarkPlugins={[remarkGfm]}>{builder.reply}</ReactMarkdown> : <MessageTyping label="正在处理本轮设计" />}
            </MessageBubbleContent></MessageBubble>
          </MessageContent></Message>
        ) : null}
        {builder.busy && builder.operations.length ? <AgentBuilderOperations operations={builder.operations} /> : null}
      </MessageScroller>
      <PromptInput
        className="ab-composer"
        aria-label="告诉助手你的需求"
        placeholder="描述目标，或说说希望怎样调整…"
        maxLength={4000}
        minRows={2}
        value={builder.input}
        onValueChange={builder.setInput}
        model={builder.modelId}
        models={builder.catalog.models.map(model => ({ value: model.reference, label: model.name }))}
        onModelChange={builder.setModelId}
        disabled={builder.loading}
        readOnly={builder.busy}
        loading={builder.busy}
        submitDisabled={!builder.modelId || builder.dirty}
        submitShortcut="modifier-enter"
        onSubmit={builder.send}
        onStop={builder.stop}
        labels={{ chooseModel: "选择规划模型", send: "发送搭建消息", stop: "停止本轮搭建" }}
      />
      <p className="ab-composer-hint">{builder.dirty ? "请先保存方案中的手动修改" : "自动保存 · ⌘ / Ctrl + Enter 发送"}</p>
    </section>
  );
}
