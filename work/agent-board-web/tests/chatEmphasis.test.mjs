import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import chatEmphasis from "../src/components/chatEmphasis.ts";

const render = text => renderToStaticMarkup(createElement(Markdown, { remarkPlugins: [chatEmphasis] }, text));

test("renders Chinese strong emphasis after an adjacent Han character", () => {
  const html = render("- 所以**不是不想改**——现在拖后腿的，是最后临门一脚的**“打分与淘汰”（决定把哪些多余的框筛掉）**。");
  assert.match(html, /<strong>不是不想改<\/strong>/);
  assert.match(html, /一脚的<strong>“打分与淘汰”（决定把哪些多余的框筛掉）<\/strong>。/);
  assert.equal(render("这样**（选中）**继续"), "<p>这样<strong>（选中）</strong>继续</p>");
});

test("leaves code, escaped stars, and unrelated punctuation intact", () => {
  assert.match(render("`字**“原文”**。`"), /<code>字\*\*“原文”\*\*。<\/code>/);
  assert.match(render("字\\*\\*“原文”\\*\\*。"), /<p>字\*\*“原文”\*\*。<\/p>/);
  assert.equal(render("text**“word”**."), "<p>text**“word”**.</p>");
});
