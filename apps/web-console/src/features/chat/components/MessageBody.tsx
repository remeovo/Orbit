import { MarkdownContent } from "../../../components/content/MarkdownContent";
import type { ChatMessage } from "../../../api/index";
import { messageText } from "../lib/chat-format";

export function MessageBody({ message }: { message: ChatMessage }) {
  const content = messageText(message);
  if (message.role === "assistant" && message.name === "streaming" && !message.content?.trim()) {
    return <p className="typing-placeholder">正在等待本地 agent 返回结果...</p>;
  }
  if (message.role === "user") {
    return <p>{content}</p>;
  }
  return <MarkdownContent content={content} />;
}
