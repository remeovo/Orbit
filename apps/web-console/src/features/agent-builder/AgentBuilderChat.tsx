import { AgentBuilderModelStatus } from "./AgentBuilderModelStatus";
import { builderModelBlockedReason } from "@orbit/runtime-contracts";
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
            <h2>{builder.mode === "workflow" ? "一起设计你的工作流程" : "你想搭建什么 Agent？"}</h2>
            <p>说说它要帮你完成什么，我们逐步确定职责和偏好。</p>
            <Button variant="outline" size="sm" className="ab-suggestion" onClick={() => builder.setInput(builder.mode === "workflow" ? "我想设计一个翻译、审校与汇总流程，先明确输入、角色和输出。" : "我想做一个翻译助手，先帮我明确它的职责。")}>
              {builder.mode === "workflow" ? "设计翻译、审校与汇总流程" : "做一个保留专业术语的翻译助手"} <ArrowUp size={14} />
            </Button>
            {agentId ? <p className="ab-plan-note">从当前卡片开始，直接描述想调整的地方。</p> : null}
          </div>
        ) : null}
        {builder.session && !builder.session.messages.length ? <div className="ab-intro"><Bot size={22} /><p>描述目标、输入和期望结果，我们一起完善配置。</p></div> : null}
        {builder.session?.historyWindow?.nextBeforeId ? <Button variant="ghost" size="sm" disabled={builder.loadingHistory} onClick={() => void builder.loadOlder()}>{builder.loadingHistory ? "正在读取历史…" : "加载更早的完整对话"}</Button> : null}
        {builder.session?.messages.map(message => (
          <Message id={`ab-message-${message.id}`} key={message.id} from={message.role} aria-label={message.role === "user" ? "你" : "搭建助手"}>
            <MessageContent>
              {message.role === "assistant" ? <MessageHeader>搭建助手</MessageHeader> : null}
              <MessageBubble variant={message.role === "user" ? "soft" : "ghost"}>
                <MessageBubbleContent>
                  {message.role === "assistant" ? <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown> : <p>{message.content}</p>}
                  {message.operations ? <AgentBuilderOperations operations={message.operations} before={message.planBefore} after={message.planAfter} sources={message.planSourcesAfter} committed /> : null}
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
        {builder.operations.length && (builder.busy || (builder.turn && builder.turn.status !== "succeeded")) ? <AgentBuilderOperations operations={builder.operations} /> : null}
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
        models={[...(builder.modelId && !builder.catalog.models.some(model => model.reference === builder.modelId) ? [{ value: builder.modelId, label: "当前模型修订已不在目录中", disabled: true }] : []), ...builder.catalog.models.map(model => ({ value: model.reference, label: model.name, disabled: Boolean(builderModelBlockedReason(model.capabilities)) }))]}
        onModelChange={builder.setModelId}
        disabled={builder.loading || builder.readOnly}
        readOnly={builder.busy}
        loading={builder.busy}
        submitDisabled={!builder.modelId || builder.dirty || Boolean(builder.modelBlockedReason) || Boolean(builder.conflict) || builder.needsProfileReview}
        submitShortcut="modifier-enter"
        onSubmit={builder.send}
        onStop={builder.stop}
        labels={{ chooseModel: "选择规划模型", send: "发送搭建消息", stop: "停止本轮搭建" }}
      />
      <AgentBuilderModelStatus catalog={builder.catalog} modelId={builder.modelId} session={builder.session} />
      <p className="ab-composer-hint">{builder.dirty ? "请先保存方案中的手动修改" : "成功后保存方案 · ⌘ / Ctrl + Enter 发送"}</p>
    </section>
  );
}
