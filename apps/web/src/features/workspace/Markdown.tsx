import { memo, type ReactNode } from "react";

type Block =
  | { type: "text" | "code"; text: string }
  | { type: "heading"; level: number; text: string }
  | { type: "ul" | "ol"; items: string[] };

const FENCE = /^\s*```\s*[\w+-]*\s*$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const ITEM = /^\s*(?:([-*•])|\d+[.)])\s+(.*)$/;

/** Takes text that is still being written, too: a code block then goes on until the end. */
function toBlocks(markdown: string): Block[] {
  const blocks: Block[] = [];
  let code: string[] | undefined;
  let current: Block | undefined; // a paragraph or list that the next line can belong to
  const add = (block: Block) => {
    blocks.push(block);
    return block;
  };
  for (const line of markdown.split(/\r?\n/)) {
    if (FENCE.test(line)) {
      if (code) {
        blocks.push({ type: "code", text: code.join("\n") });
        code = undefined;
      } else code = [];
      current = undefined;
      continue;
    }
    if (code) {
      code.push(line);
      continue;
    }
    const [, hashes, heading = ""] = HEADING.exec(line) ?? [];
    const [item, bullet, itemText = ""] = ITEM.exec(line) ?? [];
    if (line.trim() === "") current = undefined;
    else if (hashes !== undefined) {
      add({ type: "heading", level: hashes.length, text: heading });
      current = undefined;
    } else if (item !== undefined) {
      const type = bullet === undefined ? "ol" : "ul";
      if (current?.type === type) current.items.push(itemText);
      else current = add({ type, items: [itemText] });
    } else if (current?.type === "text") current.text += `\n${line}`;
    else if ((current?.type === "ul" || current?.type === "ol") && /^\s{2}/.test(line)) {
      current.items.push(`${current.items.pop() ?? ""} ${line.trim()}`);
    } else current = add({ type: "text", text: line });
  }
  if (code) blocks.push({ type: "code", text: code.join("\n") });
  return blocks;
}

const INLINE = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\s][^*\n]*)\*|\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^)\s]+)\)/g;

/** Code, bold, italics and links to other sites. Everything else stays text. */
function inline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let end = 0;
  for (const match of text.matchAll(INLINE)) {
    const [all, code, bold, italic, label, url] = match;
    const key = match.index;
    if (key > end) nodes.push(text.slice(end, key));
    if (code !== undefined) nodes.push(<code key={key}>{code}</code>);
    else if (bold !== undefined) nodes.push(<strong key={key} className="font-semibold">{inline(bold)}</strong>);
    else if (italic !== undefined) nodes.push(<em key={key}>{inline(italic)}</em>);
    else {
      nodes.push(
        <a key={key} href={url} target="_blank" rel="noreferrer" className="text-accent-fg underline underline-offset-2">
          {label}
        </a>,
      );
    }
    end = key + all.length;
  }
  if (end < text.length) nodes.push(text.slice(end));
  return nodes;
}

function toNode(block: Block, key: number): ReactNode {
  switch (block.type) {
    case "text": return <p key={key} className="whitespace-pre-line">{inline(block.text)}</p>;
    case "heading":
      return <p key={key} className={block.level === 1 ? "text-base font-semibold" : "font-semibold"}>{inline(block.text)}</p>;
    case "code":
      return (
        <pre key={key} className="overflow-x-auto rounded-lg border border-line bg-well p-3 font-mono text-xs leading-5">
          <code>{block.text}</code>
        </pre>
      );
    case "ul":
    case "ol": {
      const List = block.type;
      return <List key={key}>{block.items.map((item, index) => <li key={index}>{inline(item)}</li>)}</List>;
    }
  }
}

/** What the assistant says. It becomes React elements only, so it cannot bring HTML of its own. */
export const Markdown = memo(function Markdown({ children }: { children: string }) {
  return <div className="chat-prose leading-relaxed wrap-break-word">{toBlocks(children).map(toNode)}</div>;
});
