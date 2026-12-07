import { describe, expect, it } from 'vitest';
import { backToBox, enqueue, merge, QUEUE_MAX, queuedLabel, removeQueued } from '../chat/queue';
import type { Queued } from '../chat/queue';

const item = (id: string, text: string, extra: Partial<Queued> = {}): Queued => ({
  id,
  text,
  attachments: [],
  spoken: false,
  ...extra,
});
const file = { name: 'notes.txt', kind: 'text' as const, mime: 'text/plain', size: 4, content: 'abcd' };

describe('messages waiting while Ava answers', () => {
  it('keeps each message in the order he sent it', () => {
    const queue = enqueue(enqueue([], item('a', 'first')), item('b', 'second'));
    expect(queue.map(q => q.text)).toEqual(['first', 'second']);
  });

  it('ignores an empty message', () => {
    expect(enqueue([], item('a', '   '))).toEqual([]);
  });

  it('joins a message past the limit to the last one instead of dropping it', () => {
    let queue: Queued[] = [];
    for (let i = 0; i < QUEUE_MAX + 1; i++) queue = enqueue(queue, item(`q${i}`, `m${i}`));
    expect(queue).toHaveLength(QUEUE_MAX);
    expect(queue.at(-1)!.text).toBe(`m${QUEUE_MAX - 1}\n\nm${QUEUE_MAX}`);
  });

  it('sends everything as one message, each on its own paragraph, with all files', () => {
    const merged = merge([item('a', 'look at this', { attachments: [file] }), item('b', ' and this too ')]);
    expect(merged).toMatchObject({ id: 'a', text: 'look at this\n\nand this too', attachments: [file] });
  });

  it('reads the answer aloud only when every waiting message was said aloud', () => {
    expect(merge([item('a', 'x', { spoken: true }), item('b', 'y', { spoken: true })])!.spoken).toBe(true);
    expect(merge([item('a', 'x', { spoken: true }), item('b', 'y')])!.spoken).toBe(false);
    expect(merge([])).toBeNull();
  });

  it('removes one message', () => {
    expect(removeQueued([item('a', 'x'), item('b', 'y')], 'a').map(q => q.id)).toEqual(['b']);
  });

  it('puts waiting messages back in the box on Stop, before what he is typing', () => {
    expect(backToBox([item('a', 'one'), item('b', 'two')], 'three')).toBe('one\n\ntwo\n\nthree');
    expect(backToBox([], '')).toBe('');
  });

  it('labels a message in one line, with its files counted', () => {
    expect(queuedLabel(item('a', 'hello\n  there'))).toBe('hello there');
    expect(queuedLabel(item('a', 'hi', { attachments: [file, file] }))).toBe('hi (+ 2 files)');
    expect(queuedLabel(item('a', '', { attachments: [file] }))).toBe('1 file');
  });
});
