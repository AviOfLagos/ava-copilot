import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { WhatsAppGroup, WhatsAppGroupsRequest } from '@protocol';
import { assistantTools } from '../assistant/tools';
import type { TurnState } from '../assistant/tools';
import type { GroupsOnWhatsApp } from '../assistant/group-tools';
import { DataStore } from '../data/store';
import type { AvaStore } from '../assistant/store';

// Ava finding and watching his WhatsApp groups from his own chat, and tasks about a group in its workspace.

const group = (id: string, name: string, extra: Partial<WhatsAppGroup> = {}): WhatsAppGroup => ({
  id,
  name,
  size: 8,
  on: false,
  lastInAt: null,
  days: [],
  mode: 'quiet',
  workspaceId: null,
  workspaceConfirmed: false,
  repliesPerHour: 6,
  quietStart: null,
  quietEnd: null,
  ...extra,
});

function setup(options: { allow?: boolean; unattended?: boolean } = {}) {
  const list = [
    group('w_0000000000000001', 'Solar Team', { workspaceId: 'ws-solar' }),
    group('w_0000000000000002', 'Family'),
  ];
  const changes: WhatsAppGroupsRequest[] = [];
  const asked: string[] = [];
  const groups: GroupsOnWhatsApp = {
    find: async query => list.filter(item => item.name.toLowerCase().includes(query.toLowerCase().split(' ')[0])),
    change: async request => {
      changes.push(request);
      const target = list.find(item => item.id === request.groupId);
      if (target && request.action === 'on') target.on = true;
      if (target && request.action === 'off') target.on = false;
      if (target && request.action === 'mode') target.mode = request.mode!;
      if (target && request.action === 'workspace') {
        target.workspaceId = request.workspaceId ?? null;
        target.workspaceConfirmed = request.workspaceId != null;
      }
      return list;
    },
    workspaces: () => [{ id: 'ws-solar', name: 'Solar' }],
  };
  const turn: TurnState = {
    conversation: 'wa:me',
    userText: '',
    tainted: false,
    readWeb: false,
    readPrivate: false,
    signal: new AbortController().signal,
    deadline: Infinity,
    sent: [],
  };
  let ids = 0;
  const data = new DataStore(new DatabaseSync(':memory:'), () => String((ids += 1)));
  const tools = assistantTools({
    store: {} as AvaStore,
    data,
    approvals: {
      ask: async (_conversation, words) => {
        asked.push(words);
        return options.allow ?? true;
      },
    },
    groups,
    unattended: options.unattended,
    capabilities: { list: () => [] } as never,
    fetch: (() => undefined) as never,
    now: () => 5000,
    timeZone: 'UTC',
    turn,
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = (name: string, input: unknown) => (tools[name] as any).execute(input, { toolCallId: 't', messages: [] });
  return { tools, call, changes, asked, list, data };
}

describe('his WhatsApp groups, from his chat', () => {
  it('finds a group by name, in General until he confirms the suggested workspace', async () => {
    const { call } = setup();
    const found = await call('whatsapp_groups', { action: 'find', query: 'solar team' });
    expect(found.groups).toEqual([
      expect.objectContaining({
        name: 'Solar Team',
        watching: false,
        mode: 'off',
        workspace: 'General',
        suggestedWorkspace: 'Solar',
      }),
    ]);
  });

  it('asks him before watching a group or answering people there, and changes nothing on a no', async () => {
    const no = setup({ allow: false });
    const refused = await no.call('whatsapp_groups', { action: 'watch', groupId: 'w_0000000000000001' });
    expect(refused).toMatchObject({ done: false });
    expect(no.asked[0]).toContain('"Solar Team"');
    expect(no.changes.filter(change => change.action !== 'list')).toEqual([]);

    const yes = setup();
    await yes.call('whatsapp_groups', { action: 'answer_people', groupId: 'w_0000000000000001' });
    expect(yes.asked[0]).toMatch(/Answer anyone/);
    // Watched first, then set to answer people
    expect(yes.changes.filter(change => change.action !== 'list').map(change => change.action)).toEqual(['on', 'mode']);
    expect(yes.list[0]).toMatchObject({ on: true, mode: 'answer' });
  });

  it('goes quieter without asking: quiet, stop, General', async () => {
    const { call, asked, list } = setup();
    list[0].on = true;
    list[0].mode = 'answer';
    await call('whatsapp_groups', { action: 'quiet', groupId: list[0].id });
    await call('whatsapp_groups', { action: 'set_workspace', groupId: list[0].id, workspace: 'General' });
    await call('whatsapp_groups', { action: 'stop', groupId: list[0].id });
    expect(asked).toEqual([]);
    expect(list[0]).toMatchObject({ on: false, mode: 'quiet', workspaceConfirmed: false });
  });

  it('puts a group in a workspace only after asking, and only one that exists', async () => {
    const { call, asked, list } = setup();
    const missing = await call('whatsapp_groups', { action: 'set_workspace', groupId: list[1].id, workspace: 'Moon' });
    expect(missing.answer).toContain('Solar');
    await call('whatsapp_groups', { action: 'set_workspace', groupId: list[1].id, workspace: 'solar' });
    expect(asked[0]).toMatch(/knows/);
    expect(list[1]).toMatchObject({ workspaceId: 'ws-solar', workspaceConfirmed: true });
  });

  it('a task about a group lands in its workspace, or General', async () => {
    const { call, list, data } = setup();
    list[0].workspaceConfirmed = true;
    const placed = await call('add_task', { title: 'Order the inverters', notes: '', group: list[0].id });
    expect(placed).toMatchObject({ added: true, workspace: 'Solar' });
    expect(data.get('tasks', placed.id)?.facts).toMatchObject({
      group: 'Solar Team',
      workspace: 'Solar',
      workspaceId: 'ws-solar',
      status: 'todo',
    });
    const general = await call('add_task', { title: 'Plan the reunion', notes: '', group: list[1].id });
    expect(data.get('tasks', general.id)?.facts).toMatchObject({ workspace: 'General', status: 'todo' });
    expect(data.get('tasks', general.id)?.facts.workspaceId).toBeUndefined();
  });

  it('is never there for an agent’s run on its own', () => {
    expect(setup({ unattended: true }).tools.whatsapp_groups).toBeUndefined();
  });
});
