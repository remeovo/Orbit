import { CopyButton } from "../../../components/beui/components/motion/copy-button";
import { useRef, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import type { ChatMessage } from "../../../api/index";
import { messageText } from "../lib/chat-format";

/** 代码块复制反馈属于展示组件，不改变消息内容。 */
function CodeBlock({ children }: { children?: ReactNode }) {
  const code = useRef<HTMLPreElement>(null);
  const [notice, setNotice] = useState("");
  return <div className="chat-code-block"><CopyButton showLabel className="btn btn-ghost btn-sm" value={() => code.current?.textContent ?? ""} labels={{ copy: "复制代码", copied: "已复制" }} onCopy={() => setNotice("")} onCopyError={() => setNotice("复制失败，请手动选择文本")} />{notice ? <span role="status">{notice}</span> : null}<pre ref={code}>{children}</pre></div>;
}

const markdownComponents: Components = {
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  a({ children, href }) {
    return (
      <a href={href} rel="noreferrer" target="_blank">
        {children}
      </a>
    );
  },
};

export function MessageBody({ message }: { message: ChatMessage }) {
  const content = messageText(message);
  if (message.role === "assistant" && message.name === "streaming" && !message.content?.trim()) {
    return <p className="typing-placeholder">正在等待本地 agent 返回结果...</p>;
  }
  if (message.role === "user") {
    return <p>{content}</p>;
  }
  return (
    <div className="markdown-body">
      <ReactMarkdown components={markdownComponents} rehypePlugins={[rehypeHighlight]} remarkPlugins={[remarkGfm]}>
        {content}
      </ReactMarkdown>
    </div>
  );
}
