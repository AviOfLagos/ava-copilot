import { describe, expect, it } from 'vitest';
import { askedBefore, emptyChat, fromStored, lastEditable } from '../chat';
import type { ChatState } from '../chat';
import { parseBlocks, parseInline } from '../chat/markdown';

const view = (messages: { id: number; role: 'user' | 'assistant'; text: string; at: number }[], upTo?: number) => ({
  id: 'dc_abcdefgh12',
  title: 'T',
  pinned: false,
  model: null,
  busy: false,
  summary: upTo ? { upTo, at: 5 } : null,
  messages: messages.map(message => ({ ...message, tools: [], attachments: [] })),
});

describe('Markdown in answers', () => {
  it('reads headings, lists, code, quotes and tables', () => {
    const blocks = parseBlocks(
      '# Plan\n\n- one\n- two\n\n```ts\nconst x = 1;\n```\n\n> quoted\n\n| A | B |\n|---|---|\n| 1 | 2 |',
    );
    expect(blocks.map(block => block.kind)).toEqual(['heading', 'list', 'code', 'quote', 'table']);
    expect(blocks[2]).toMatchObject({ lang: 'ts', text: 'const x = 1;' });
    expect(blocks[4]).toMatchObject({ head: ['A', 'B'], rows: [['1', '2']] });
  });

  it('links only to https and mailto', () => {
    expect(parseInline('[a](https://x.example)')[0]).toMatchObject({ kind: 'link', href: 'https://x.example' });
    expect(parseInline('[a](javascript:alert(1))').every(node => node.kind === 'text')).toBe(true);
    expect(parseInline('**bold** and `code`').map(node => node.kind)).toEqual(['strong', 'text', 'code']);
  });
});

describe('The chat as Ava Brain keeps it', () => {
  it('keeps the window’s notes in their place and drops words now kept', () => {
    const state: ChatState = {
      ...emptyChat('dc_abcdefgh12'),
      lines: [
        { id: 'm1', role: 'you', text: 'hi', at: 100 },
        { id: 'n1', role: 'note', tone: 'error', text: 'Model busy', at: 250 },
      ],
    };
    const next = fromStored(
      state,
      view([
        { id: 1, role: 'user', text: 'hi', at: 101 },
        { id: 2, role: 'assistant', text: 'hello', at: 200 },
      ]),
    );
    expect(next.lines.map(line => line.id)).toEqual(['s1', 's2', 'n1']);
    expect(lastEditable(next)).toMatchObject({ mid: 1 });
    expect(askedBefore(next, next.lines[1])).toMatchObject({ text: 'hi' });
  });

  it('marks where the summary ends', () => {
    const next = fromStored(
      emptyChat('dc_abcdefgh12'),
      view(
        [
          { id: 1, role: 'user', text: 'a', at: 1 },
          { id: 2, role: 'assistant', text: 'b', at: 2 },
          { id: 3, role: 'user', text: 'c', at: 3 },
        ],
        2,
      ),
    );
    expect(next.lines.map(line => line.id)).toEqual(['s1', 's2', 'summary', 's3']);
  });
});
