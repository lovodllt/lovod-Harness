import { useRef, useState, type HTMLAttributes, type ImgHTMLAttributes } from "react";
import { Check, Copy, ImageIcon } from "lucide-react";
import Markdown, { type Components, type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkBreaks from "remark-breaks";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import chatEmphasis from "./chatEmphasis";
import "katex/dist/katex.min.css";

function CodeBlock({ node, children }: HTMLAttributes<HTMLPreElement> & ExtraProps) {
  const pre = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const code = node?.children.find(child => child.type === "element" && child.tagName === "code");
  const classes = code?.type === "element" ? code.properties.className : undefined;
  const language = Array.isArray(classes) ? classes.find(value => typeof value === "string" && value.startsWith("language-")) : undefined;
  async function copy() {
    if (!pre.current) return;
    try {
      await navigator.clipboard.writeText(pre.current.textContent?.replace(/\n$/, "") ?? "");
      setCopied(true);
      setCopyFailed(false);
    } catch {
      if (pre.current) {
        const range = document.createRange();
        range.selectNodeContents(pre.current);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
      }
      setCopyFailed(true);
    }
  }
  return <div className="chat-code">
    <div className="chat-code-header">
      <span>{typeof language === "string" ? language.slice(9) : "代码"}</span>
      <button type="button" onClick={() => void copy()} aria-label="复制代码">
        {copied ? <Check size={13} /> : <Copy size={13} />}{copied ? "已复制" : copyFailed ? "已选中代码" : "复制"}
      </button>
    </div>
    <pre ref={pre}>{children}</pre>
  </div>;
}

function MessageImage({ alt, src }: ImgHTMLAttributes<HTMLImageElement> & ExtraProps) {
  const [show, setShow] = useState(false);
  if (!src || !/^https?:\/\//i.test(src)) return <>{alt || "图片"}</>;
  return show
    ? <img className="chat-markdown-image" src={src} alt={alt ?? ""} referrerPolicy="no-referrer" loading="lazy" />
    : <button type="button" className="chat-load-image" onClick={() => setShow(true)}><ImageIcon size={15} />{alt ? `查看图片 · ${alt}` : "查看图片"}</button>;
}

const components: Components = {
  img: MessageImage,
  pre: CodeBlock,
  table: ({ children }) => <div className="chat-table" tabIndex={0}><table>{children}</table></div>,
  a: ({ href, children }) => /^https?:\/\//i.test(href ?? "") ? <a href={href} target="_blank" rel="noreferrer">{children}</a> : <>{children}</>,
};

export default function ChatMarkdown({ text, preserveLines, textOnly }: { text: string; preserveLines: boolean; textOnly?: boolean }) {
  return <div className="chat-text chat-markdown">
    <Markdown skipHtml disallowedElements={textOnly ? ["img"] : undefined} components={components} remarkPlugins={preserveLines ? [remarkGfm, remarkMath, chatEmphasis, remarkBreaks] : [remarkGfm, remarkMath, chatEmphasis]}
      rehypePlugins={[rehypeKatex, [rehypeHighlight, { detect: false }]]}>{text}</Markdown>
  </div>;
}
