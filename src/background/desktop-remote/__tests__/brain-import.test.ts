import { describe, expect, it } from 'vitest';
import { BRAIN_DATA_PART_MAX, BRAIN_DATA_TEXT_MAX } from '@src/shared/lib/protocol/companion';
import type { BrainDataImportRequest } from '@src/shared/lib/protocol/companion';
import type { InboxItem, KnowledgeChunk, KnowledgeItem, Person, Task } from '@extension/storage';
import { importIntoBrain, inboxItem, knowledgeItem, newest, personItem, taskItem } from '../brain-import';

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

  it('sends each kind in parts, the first replacing, and an empty kind still clears', async () => {
    const parts: BrainDataImportRequest[] = [];
    const many = Array.from({ length: BRAIN_DATA_PART_MAX + 1 }, (_, index) =>
      taskItem({ id: `t${index}`, title: 'x', status: 'open', updatedAt: index } as Task),
    );
    const counts = await importIntoBrain(
      { knowledge: async () => [], people: async () => [], tasks: async () => many, inbox: async () => [] },
      async part => {
        parts.push(part);
        return { count: part.items.length };
      },
    );
    expect(parts.map(part => `${part.kind}:${part.first}:${part.items.length}`)).toEqual([
      'knowledge:true:0',
      'people:true:0',
      `tasks:true:${BRAIN_DATA_PART_MAX}`,
      'tasks:false:1',
      'inbox:true:0',
    ]);
    expect(counts.tasks).toBe(1);
  });

  it('keeps the newest', () => {
    expect(newest([{ updatedAt: 1 }, { updatedAt: 3 }, { updatedAt: 2 }]).map(item => item.updatedAt)).toEqual([
      3, 2, 1,
    ]);
  });
});
