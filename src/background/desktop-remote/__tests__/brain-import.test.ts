import { describe, expect, it } from 'vitest';
import { BRAIN_DATA_PART_BYTES, BRAIN_DATA_PART_MAX, BRAIN_DATA_TEXT_MAX } from '@src/shared/lib/protocol/companion';
import type { BrainDataImportRequest } from '@src/shared/lib/protocol/companion';
import type { InboxItem, KnowledgeChunk, KnowledgeItem, Person, Task } from '@extension/storage';
import { each, importIntoBrain, inboxItem, knowledgeItem, newest, personItem, taskItem } from '../brain-import';

// Made-up records only: the repo is public
describe('brain import', () => {
  it('joins a note’s chunks in order and cuts it to what Ava Brain keeps', () => {
    const item = {
      id: 'k1',
      title: '',
      url: 'https://example.com/a',
      sourceType: 'page',
      sourceDate: 86_400_000,
      updatedAt: 5,
    } as KnowledgeItem;
    const chunks = [
      { itemId: 'k1', index: 1, text: 'second' },
      { itemId: 'k1', index: 0, text: 'first' },
    ] as KnowledgeChunk[];
    expect(knowledgeItem(item, chunks)).toMatchObject({ title: 'https://example.com/a', text: 'first\nsecond' });
    const long = knowledgeItem(item, [
      { itemId: 'k1', index: 0, text: 'x'.repeat(BRAIN_DATA_TEXT_MAX + 50) } as KnowledgeChunk,
    ]);
    expect(long.text).toHaveLength(BRAIN_DATA_TEXT_MAX);
    expect(long.facts).toEqual({ from: 'page', url: 'https://example.com/a', date: '1970-01-02' });
  });

  it('finds a person by their other names and contacts', () => {
    const person = {
      id: 'p1',
      name: 'Sam Rivera',
      about: 'Designer',
      aliases: [{ text: 'Sammy', workspaceId: null }],
      emails: ['sam@example.com'],
      phones: [],
      handles: [{ kind: 'whatsapp', value: '+10000000000', workspaceId: null }],
      updatedAt: 3,
    } as unknown as Person;
    const out = personItem(person);
    expect(out.aliases).toEqual(['Sammy', 'sam@example.com', '+10000000000']);
    expect(out.text).toContain('Designer');
  });

  it('gives tasks Ava Brain’s statuses, and keeps Inbox status', () => {
    expect(taskItem({ id: 't1', title: 'A', status: 'open', updatedAt: 1 } as Task).facts).toEqual({ status: 'todo' });
    expect(taskItem({ id: 't2', title: 'B', status: 'dropped', updatedAt: 1 } as Task).facts).toEqual({
      status: 'done',
      dropped: 'yes',
    });
    const inbox = inboxItem({
      id: 'i1',
      title: 'Hi',
      body: 'Body',
      kind: 'message',
      source: 'whatsapp',
      status: 'unread',
      priority: 'normal',
      createdAt: 0,
      updatedAt: 1,
    } as unknown as InboxItem);
    expect(inbox.facts).toMatchObject({ kind: 'message', from: 'whatsapp', status: 'unread' });
  });

  it('sends each kind in parts under one import id, the last one marked, and an empty kind still swaps', async () => {
    const parts: BrainDataImportRequest[] = [];
    const many = Array.from({ length: BRAIN_DATA_PART_MAX + 1 }, (_, index) =>
      taskItem({ id: `t${index}`, title: 'x', status: 'open', updatedAt: index } as Task),
    );
    let ids = 0;
    const counts = await importIntoBrain(
      {
        knowledge: () => each([], x => x),
        people: () => each([], x => x),
        tasks: () => each(many, x => x),
        inbox: () => each([], x => x),
      },
      async part => {
        parts.push(part);
        return { count: part.items.length };
      },
      () => `import-${(ids += 1)}`,
    );
    expect(parts.map(part => `${part.kind}:${part.importId}:${part.first}:${part.last}:${part.items.length}`)).toEqual([
      'knowledge:import-1:true:true:0',
      'people:import-2:true:true:0',
      `tasks:import-3:true:false:${BRAIN_DATA_PART_MAX}`,
      'tasks:import-3:false:true:1',
      'inbox:import-4:true:true:0',
    ]);
    expect(counts.tasks).toBe(1);
  });

  it('keeps a part under the byte limit when its texts are three-byte characters', async () => {
    const parts: BrainDataImportRequest[] = [];
    const wide = Array.from({ length: 200 }, (_, index) => ({
      id: `k${index}`,
      title: '筆記',
      text: '知'.repeat(BRAIN_DATA_TEXT_MAX),
      facts: {},
      aliases: [],
      updatedAt: index,
    }));
    await importIntoBrain(
      {
        knowledge: () => each(wide, x => x),
        people: () => each([], x => x),
        tasks: () => each([], x => x),
        inbox: () => each([], x => x),
      },
      async part => {
        parts.push(part);
        return { count: 0 };
      },
    );
    const knowledge = parts.filter(part => part.kind === 'knowledge');
    expect(knowledge.length).toBeGreaterThan(1);
    for (const part of knowledge) {
      expect(new TextEncoder().encode(JSON.stringify(part.items)).length).toBeLessThanOrEqual(BRAIN_DATA_PART_BYTES);
    }
    expect(knowledge.reduce((sum, part) => sum + part.items.length, 0)).toBe(200);
  });

  it('keeps the newest', () => {
    expect(newest([{ updatedAt: 1 }, { updatedAt: 3 }, { updatedAt: 2 }]).map(item => item.updatedAt)).toEqual([
      3, 2, 1,
    ]);
  });
});
