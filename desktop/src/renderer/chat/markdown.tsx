import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { Icon } from '../icons';
import type { ReactNode } from 'react';

/**
 * Ava's answers as Markdown (docs/desktop-chat-parity.md): headings, lists, quotes, tables, code blocks with a Copy
 * button, and inline code, bold, italics and links. Built as React elements from the text, never as HTML, so nothing
 * in an answer can run in the window. Links open in his browser (https only, by the main process).
 */

export type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'quote'; text: string }
  | { kind: 'table'; head: string[]; rows: string[][] }
  | { kind: 'rule' };

const FENCE = /^\s*(```|~~~)\s*([\w+-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const TABLE_SPLIT = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map(cell => cell.trim());

/** The text as blocks. Pure, so it is tested without a window. */
export function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: 'paragraph', text: paragraph.join('\n') });
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const body: string[] = [];
      i++;
      while (i < lines.length && !new RegExp(`^\\s*${fence[1]}\\s*$`).test(lines[i])) body.push(lines[i++]);
      blocks.push({ kind: 'code', lang: fence[2], text: body.join('\n') });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: 'heading', level: heading[1].length, text: heading[2].replace(/\s+#+\s*$/, '') });
      continue;
    }
    if (RULE.test(line) && !paragraph.length) {
      blocks.push({ kind: 'rule' });
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_SPLIT.test(lines[i + 1])) {
      flush();
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      i--;
      blocks.push({ kind: 'table', head, rows });
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = NUMBERED.exec(line);
    if (bullet || numbered) {
      flush();
      const ordered = Boolean(numbered && !bullet);
      const items: string[] = [];
      const pattern = ordered ? NUMBERED : BULLET;
      while (i < lines.length) {
        const match = pattern.exec(lines[i]);
        if (match) items.push(match[1]);
        else if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length)
          items[items.length - 1] += `\n${lines[i].trim()}`;
        else break;
        i++;
      }
      i--;
      blocks.push({ kind: 'list', ordered, items });
      continue;
    }
    if (QUOTE.test(line)) {
      flush();
      const quoted: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) quoted.push(QUOTE.exec(lines[i++])![1]);
      i--;
      blocks.push({ kind: 'quote', text: quoted.join('\n') });
      continue;
    }
    paragraph.push(line);
  }
  flush();
  return blocks;
}

export type Inline =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'strong'; children: Inline[] }
  | { kind: 'em'; children: Inline[] }
  | { kind: 'link'; href: string; children: Inline[] }
  // An @ reference to a person, file or meeting (direction B, #419): shown as a chip, never a link
  | { kind: 'ref'; text: string };

const INLINE =
  /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|\*\*([^*]+?)\*\*|__([^_]+?)__|\*([^*\s][^*]*?)\*|(?<![\w])_([^_\s][^_]*?)_(?![\w])|\[([^\]]+)\]\(([^)\s]+)\)|(https:\/\/[^\s<>()]+[^\s<>().,;:!?'"])|(?<![\w@.])@([\p{L}\d][\p{L}\d_-]*(?:\.[\p{L}\d][\p{L}\d_-]*)*)/u;

/** A line's inline marks. Links only to https and mailto; anything else stays plain text. */
export function parseInline(text: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  let rest = text;
  while (rest) {
    const match = depth > 3 ? null : INLINE.exec(rest);
    if (!match) {
      out.push({ kind: 'text', text: rest });
      break;
    }
    if (match.index > 0) out.push({ kind: 'text', text: rest.slice(0, match.index) });
    const [whole, , code, strong1, strong2, em1, em2, label, href, bare, ref] = match;
    if (code !== undefined) out.push({ kind: 'code', text: code.trim() ? code.replace(/^ (.*) $/, '$1') : code });
    else if (strong1 ?? strong2) out.push({ kind: 'strong', children: parseInline(strong1 ?? strong2, depth + 1) });
    else if (em1 ?? em2) out.push({ kind: 'em', children: parseInline(em1 ?? em2, depth + 1) });
    else if (label !== undefined) {
      if (/^(https:\/\/|mailto:)/i.test(href))
        out.push({ kind: 'link', href, children: parseInline(label, depth + 1) });
      else out.push({ kind: 'text', text: whole });
    } else if (bare) out.push({ kind: 'link', href: bare, children: [{ kind: 'text', text: bare }] });
    else if (ref) out.push({ kind: 'ref', text: `@${ref}` });
    rest = rest.slice(match.index + whole.length);
  }
  return out;
}

function InlineView({ nodes }: { nodes: Inline[] }) {
  return (
    <>
      {nodes.map((node, index) => {
        switch (node.kind) {
          case 'text':
            return <span key={index}>{node.text}</span>;
          case 'code':
            return <code key={index}>{node.text}</code>;
          case 'ref':
            return (
              <span key={index} className="md-ref">
                {node.text}
              </span>
            );
          case 'strong':
            return (
              <strong key={index}>
                <InlineView nodes={node.children} />
              </strong>
            );
          case 'em':
            return (
              <em key={index}>
                <InlineView nodes={node.children} />
              </em>
            );
          case 'link':
            return (
              <a key={index} href={node.href} target="_blank" rel="noreferrer noopener">
                <InlineView nodes={node.children} />
              </a>
            );
        }
      })}
    </>
  );
}

const inline = (text: string) => <InlineView nodes={parseInline(text)} />;

function withBreaks(text: string): ReactNode {
  const parts = text.split('\n');
  return parts.map((part, index) => (
    <span key={index}>
      {inline(part)}
      {index < parts.length - 1 ? <br /> : null}
    </span>
  ));
}

export function CopyButton({
  text,
  label = 'Copy',
  className = 'ghost small',
  iconOnly = false,
}: {
  text: string;
  label?: string;
  className?: string;
  // A round icon button under a message: the label is its tooltip and its name for a screen reader
  iconOnly?: boolean;
}) {
  const [done, setDone] = useState(false);
  const words = done ? 'Copied' : label;
  return (
    <button
      type="button"
      className={className}
      aria-label={iconOnly ? words : undefined}
      data-tip={iconOnly ? words : undefined}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}>
      <Icon icon={done ? Check : Copy} size={iconOnly ? 15 : 14} />
      {iconOnly ? null : words}
    </button>
  );
}

export function Markdown({ text }: { text: string }) {
  const blocks = parseBlocks(text);
  return (
    <div className="md">
      {blocks.map((block, index) => {
        switch (block.kind) {
          case 'heading': {
            const Tag = `h${Math.min(6, block.level + 2)}` as 'h3';
            return <Tag key={index}>{inline(block.text)}</Tag>;
          }
          case 'paragraph':
            return <p key={index}>{withBreaks(block.text)}</p>;
          case 'code':
            return (
              <div key={index} className="md-code">
                <div className="md-code-top">
                  <span className="muted">{block.lang || 'text'}</span>
                  <CopyButton text={block.text} />
                </div>
                <pre>
                  <code>{block.text}</code>
                </pre>
              </div>
            );
          case 'list': {
            const Tag = block.ordered ? 'ol' : 'ul';
            return (
              <Tag key={index}>
                {block.items.map((item, at) => (
                  <li key={at}>{withBreaks(item)}</li>
                ))}
              </Tag>
            );
          }
          case 'quote':
            return <blockquote key={index}>{withBreaks(block.text)}</blockquote>;
          case 'table':
            return (
              <div key={index} className="md-table">
                <table>
                  <thead>
                    <tr>
                      {block.head.map((cell, at) => (
                        <th key={at}>{inline(cell)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, at) => (
                      <tr key={at}>
                        {row.map((cell, col) => (
                          <td key={col}>{inline(cell)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'rule':
            return <hr key={index} />;
        }
      })}
    </div>
  );
}
