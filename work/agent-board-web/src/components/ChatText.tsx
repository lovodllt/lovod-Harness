import { lazy, memo, Suspense } from "react";

const ChatMarkdown = lazy(() => import("./ChatMarkdown"));

export const ChatText = memo(function ChatText({ text, preserveLines, textOnly }: {
  text: string;
  preserveLines: boolean;
  textOnly?: boolean;
}) {
  if (!text) return null;
  return <Suspense fallback={<div className="chat-text chat-plain">{textOnly ? "" : text}</div>}>
    <ChatMarkdown text={text} preserveLines={preserveLines} textOnly={textOnly} />
  </Suspense>;
});
