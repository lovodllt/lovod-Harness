import type { Nodes, Root, Strong, Text } from "mdast";

const literalBold = /(?<!\*)\*\*([^*\r\n]+)\*\*(?!\*)/gu;
const hanBefore = /\p{Script=Han}$/u;
const hanAfter = /^\p{Script=Han}/u;
const punctuationBefore = /\p{P}$/u;
const punctuationAfter = /^\p{P}/u;

function restoreBold(node: Text, source: string) {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  // Escaped stars and character entities can look identical after parsing.
  if (start === undefined || end === undefined || source.slice(start, end) !== node.value) return;
  const parts: (Text | Strong)[] = [];
  let offset = 0;
  for (const match of node.value.matchAll(literalBold)) {
    const value = match[1];
    const before = node.value.slice(0, match.index);
    const after = node.value.slice(match.index + match[0].length);
    if (!/\p{Script=Han}/u.test(value) || value !== value.trim()
      || !(hanBefore.test(before) && punctuationAfter.test(value) || punctuationBefore.test(value) && hanAfter.test(after))) continue;
    if (match.index > offset) parts.push({ type: "text", value: node.value.slice(offset, match.index) });
    parts.push({ type: "strong", children: [{ type: "text", value }] });
    offset = match.index + match[0].length;
  }
  if (!parts.length) return;
  if (offset < node.value.length) parts.push({ type: "text", value: node.value.slice(offset) });
  return parts;
}

function restoreChildren(node: Nodes, source: string) {
  if (!("children" in node) || node.type === "link" || node.type === "linkReference" || node.type === "strong") return;
  const children: Nodes[] = node.children;
  for (let index = 0; index < children.length; index++) {
    const child = children[index];
    if (child.type !== "text") {
      restoreChildren(child, source);
      continue;
    }
    const parts = restoreBold(child, source);
    if (parts) {
      children.splice(index, 1, ...parts);
      index += parts.length - 1;
    }
  }
}

export default function chatEmphasis() {
  return (tree: Root, file: { toString(): string }) => { restoreChildren(tree, file.toString()); };
}
