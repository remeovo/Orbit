import { CopyButton } from "../beui/components/motion/copy-button";
import { useRef, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";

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

/** 渲染模型文本中的 Markdown，保留代码复制和安全链接。 */
export function MarkdownContent({ content, allowImages = true }: { content: string; allowImages?: boolean }) {
  return <div className="markdown-body">
    <ReactMarkdown disallowedElements={allowImages ? undefined : ["img"]} components={markdownComponents} rehypePlugins={[rehypeHighlight]} remarkPlugins={[remarkGfm]}>
      {content}
    </ReactMarkdown>
  </div>;
}
