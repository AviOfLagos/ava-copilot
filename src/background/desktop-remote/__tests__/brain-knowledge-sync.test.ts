import { describe, expect, it } from 'vitest';
import type { BrainOwnDoc, BrainOwnKnowledgeReply } from '@src/shared/lib/protocol/companion';
import { BrainKnowledgeSync, DEFAULT_BRAIN_KNOWLEDGE_SYNC, isFromBrain } from '../brain-knowledge-sync';
import type { BrainKnowledgeSyncState } from '../brain-knowledge-sync';

const doc = (key: string, version = '1:1', from: 'file' | 'link' = 'file'): BrainOwnDoc => ({
  key,
  title: key,
  version,
  from,
  where: from === 'link' ? `https://example.com/${key}` : `/Users/someone/${key}.md`,
});

function setup(brain: { docs: BrainOwnDoc[]; complete?: boolean; texts?: Record<string, string> }) {
  let state: BrainKnowledgeSyncState = { ...DEFAULT_BRAIN_KNOWLEDGE_SYNC };
  const held = new Map<string, string>();
  const asked: string[][] = [];
  const sync = new BrainKnowledgeSync({
    getState: async () => state,
    setState: async next => {
      state = next;
    },
    fetch: async (keys): Promise<BrainOwnKnowledgeReply> => {
      asked.push(keys);
      return {
        ok: true,
        docs: brain.docs,
        complete: brain.complete ?? true,
        texts: keys.flatMap(key => {
          const text = brain.texts?.[key] ?? (brain.docs.some(item => item.key === key) ? `words of ${key}` : null);
          return text === null ? [] : [{ key, text }];
        }),
      };
    },
    save: async item => {
      if (item.key === 'broken') throw new Error('no');
      held.set(item.key, item.text);
    },
    remove: async key => {
      held.delete(key);
    },
    missing: async keys => new Set(keys.filter(key => !held.has(key))),
    now: () => 0,
  });
  return { sync, held, asked, state: () => state };
}

describe('BrainKnowledgeSync', () => {
  it('takes new documents, then only what changed', async () => {
    const brain = { docs: [doc('a'), doc('b', '1:1', 'link')] };
    const { sync, held, asked, state } = setup(brain);
    await sync.tick(true);
    expect([...held.keys()].sort()).toEqual(['a', 'b']);
    expect(state().kept).toEqual({ a: '1:1', b: '1:1' });

    asked.length = 0;
    await sync.tick(true);
    // Nothing changed: only the list is asked for
    expect(asked).toEqual([[]]);

    brain.docs = [doc('a', '2:1'), doc('b', '1:1', 'link')];
    asked.length = 0;
    await sync.tick(true);
    expect(asked).toEqual([[], ['a']]);
  });

  it('drops one Ava Brain no longer lists, but only when the list is complete', async () => {
    const brain: { docs: BrainOwnDoc[]; complete?: boolean } = { docs: [doc('a'), doc('b')] };
    const { sync, held } = setup(brain);
    await sync.tick(true);
    brain.docs = [doc('a')];
    brain.complete = false;
    await sync.tick(true);
    expect(held.has('b')).toBe(true);
    brain.complete = true;
    await sync.tick(true);
    expect([...held.keys()]).toEqual(['a']);
  });

  it('never lets one document that fails hold up the others', async () => {
    const { sync, held, state } = setup({ docs: [doc('broken'), doc('fine')] });
    await sync.tick(true);
    expect([...held.keys()]).toEqual(['fine']);
    // Not marked kept: tried again
    expect(state().kept.broken).toBeUndefined();
  });

  it('takes at most ten a round, and goes on at the next tick', async () => {
    const docs = Array.from({ length: 13 }, (_, i) => doc(`d${String(i).padStart(2, '0')}`));
    const { sync, held } = setup({ docs });
    await sync.tick(true);
    expect(held.size).toBe(10);
    await sync.tick();
    expect(held.size).toBe(13);
  });

  it('tells its own documents apart, so they are never sent back', () => {
    expect(isFromBrain({ sourceId: 'brain:kf:ks-1:abc' })).toBe(true);
    expect(isFromBrain({ sourceId: 'https://example.com' })).toBe(false);
    expect(isFromBrain({})).toBe(false);
  });

  it('takes a document again when he deleted it here', async () => {
    const { sync, held } = setup({ docs: [doc('a')] });
    await sync.tick(true);
    held.delete('a');
    await sync.tick(true);
    expect(held.has('a')).toBe(true);
  });
});
