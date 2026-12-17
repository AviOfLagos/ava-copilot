import { describe, expect, it } from 'vitest';
import type { DockerState, WhatsAppStatus } from '@protocol';
import {
  browserHealth,
  calendarHealth,
  CONNECTION_HEALTH_SETTING,
  ConnectionHealthWatch,
  DOWN_CHECKS,
  dockerHealth,
  localModelHealth,
  obsidianHealth,
  whatsappHealth,
} from '../connections/health';
import type { HealthSources } from '../connections/health';
import { memoryLogger } from '../log';

const vault = { id: 'v1', name: 'Notes', path: '/tmp/Notes', found: 'chosen' as const, usable: true };
const docker = (state: DockerState['state']): DockerState => ({
  state,
  message: '',
  version: '29.0',
  imageReady: true,
  runtime: 'colima',
});
const wa = (state: WhatsAppStatus['state'], extra: Partial<WhatsAppStatus> = {}) =>
  ({ state, number: '15550001234', message: null, needsFirstMessage: false, ...extra }) as WhatsAppStatus;
const ollama = { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2' };

describe('connection health in plain words', () => {
  it('says what is wrong and gives the one fix', () => {
    expect(obsidianHealth({ chosen: vault }, null).state).toBe('ok');
    expect(obsidianHealth({ chosen: { ...vault, usable: false } }, null)).toMatchObject({
      state: 'attention',
      line: expect.stringMatching(/Choose your vault again/),
    });
    expect(obsidianHealth({ chosen: null }, null).state).toBe('off');
    const named = {
      connectors: [],
      calendar: { macEnabled: false, macCalendarIds: null, icsSet: false, reminders: true, remindMinutes: 10 },
      obsidian: { vaultId: 'v1', name: 'Notes', readNotes: true, lastSyncAt: null, lastError: null },
      updatedAt: 1,
    };
    // The browser uses Ava Brain's vault and Ava Brain lost it: the vault "gone after an update"
    expect(obsidianHealth({ chosen: null }, named)).toMatchObject({
      state: 'attention',
      line: expect.stringMatching(/no longer has/),
    });

    expect(calendarHealth({ access: 'granted' }, null).state).toBe('ok');
    expect(calendarHealth({ access: 'not_determined', lost: true }, null)).toMatchObject({
      state: 'attention',
      fix: 'allow_calendar',
      fixLabel: 'Allow Calendar again',
    });
    // Never asked for, and the browser does not read it: not set up, not broken
    expect(calendarHealth({ access: 'not_determined' }, null).state).toBe('off');

    expect(localModelHealth(ollama, { answering: true, message: 'Answering.' })).toMatchObject({
      state: 'ok',
      name: 'Ollama',
    });
    expect(localModelHealth(ollama, { answering: false, message: 'Nothing answered at its address.' })).toMatchObject({
      state: 'attention',
      line: 'Ollama is not running.',
      fix: 'open_ollama',
    });
    expect(localModelHealth({ ...ollama, baseUrl: 'https://api.example.com/v1' }, null).state).toBe('off');

    expect(dockerHealth(docker('up')).state).toBe('ok');
    expect(dockerHealth(docker('down'))).toMatchObject({
      state: 'attention',
      name: 'Docker (Colima)',
      fix: 'start_docker',
    });
    expect(dockerHealth(docker('missing')).state).toBe('off');

    expect(whatsappHealth(wa('linked')).state).toBe('ok');
    expect(whatsappHealth(wa('linked', { needsFirstMessage: true })).state).toBe('attention');
    expect(whatsappHealth(wa('failed'))).toMatchObject({ state: 'attention', fix: null });
    expect(whatsappHealth(wa('disconnected')).fix).toBe('restart_whatsapp');
    // A vault read that failed is not "not set up": that would close his Inbox item
    expect(obsidianHealth(null, null).state).toBe('attention');
    expect(whatsappHealth(wa('not_linked')).state).toBe('off');

    const connector = {
      id: 'c1',
      name: 'Notes server',
      host: null,
      kind: 'mcp_http' as const,
      authKind: 'oauth' as const,
      status: 'needs_auth' as const,
      lastError: null,
      workspaces: 1,
      tools: [],
    };
    const mirror = {
      connectors: [connector],
      calendar: { macEnabled: true, macCalendarIds: null, icsSet: false, reminders: true, remindMinutes: 10 },
      obsidian: { vaultId: null, name: null, readNotes: true, lastSyncAt: null, lastError: null },
      updatedAt: 1,
    };
    expect(browserHealth(mirror)).toMatchObject({ state: 'attention', line: expect.stringMatching(/Notes server/) });
    expect(browserHealth(null).state).toBe('off');
    // He wants the Calendar read: refused is broken, with the fix
    expect(calendarHealth({ access: 'denied' }, mirror).fix).toBe('allow_calendar');
  });
});

describe('ConnectionHealthWatch', () => {
  const setup = (seed: Record<string, string> = {}) => {
    const settings = new Map(Object.entries(seed));
    let dockerState: DockerState['state'] = 'up';
    let at = 1000;
    const filed: string[] = [];
    const closed: string[] = [];
    const sources: HealthSources = {
      mirror: () => null,
      vaults: async () => ({ chosen: null }),
      calendar: async () => ({ access: 'not_determined' }),
      model: () => null,
      checkModel: async () => ({ answering: true, message: '' }),
      docker: async () => docker(dockerState),
      whatsapp: () => wa('not_linked'),
    };
    const watch = new ConnectionHealthWatch({
      sources,
      inbox: {
        dropped: id => {
          filed.push(id);
          return `item-${id}`;
        },
        back: id => void closed.push(id),
      },
      settings: {
        setting: key => settings.get(key) ?? null,
        setSetting: (key, value) => void (value === null ? settings.delete(key) : settings.set(key, value)),
      },
      log: memoryLogger(),
      now: () => (at += 1000),
    });
    return { watch, settings, filed, closed, setDocker: (state: DockerState['state']) => (dockerState = state) };
  };

  it('files one Inbox item when a working connection stops, and closes it when it works again', async () => {
    const { watch, filed, closed, setDocker } = setup();
    await watch.check();
    setDocker('down');
    await watch.check();
    // One bad check is not news
    expect(filed).toEqual([]);
    for (let i = 1; i < DOWN_CHECKS + 2; i++) await watch.check();
    expect(filed).toEqual(['docker']);
    setDocker('up');
    const items = await watch.check();
    expect(closed).toEqual(['item-docker']);
    expect(items.find(item => item.id === 'docker')?.okAt).toEqual(expect.any(Number));
  });

  it('never files for a connection that never worked', async () => {
    const { watch, filed, setDocker } = setup();
    setDocker('down');
    for (let i = 0; i < DOWN_CHECKS + 2; i++) await watch.check();
    expect(filed).toEqual([]);
  });

  it('remembers what worked across a restart: one that worked before an update and not after is filed', async () => {
    const before = setup();
    await before.watch.check();
    const after = setup({ [CONNECTION_HEALTH_SETTING]: before.settings.get(CONNECTION_HEALTH_SETTING)! });
    after.setDocker('down');
    for (let i = 0; i < DOWN_CHECKS; i++) await after.watch.check();
    expect(after.filed).toEqual(['docker']);
  });

  it('reads a kept value it cannot parse as nothing kept', async () => {
    const { watch } = setup({ [CONNECTION_HEALTH_SETTING]: 'not json' });
    await expect(watch.check()).resolves.toHaveLength(6);
  });
});
