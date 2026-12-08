import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DESKTOP_SETTINGS_ROUTES,
  SETTINGS_ROUTES,
  desktopSettingsListReplySchema,
  desktopSettingsSetReplySchema,
  settingsSyncReplySchema,
} from '@protocol';
import { SettingsStore } from '../settings/store';
import { startTestBrain } from './helpers';

// The settings mirror (docs/desktop-port.md §1): one row per record, the newer write wins
const NOW = 1_000_000;

describe('SettingsStore', () => {
  const store = () => new SettingsStore(new DatabaseSync(':memory:'));

  it('keeps the newer write per record, and a tie or an older one changes nothing', () => {
    const settings = store();
    expect(settings.offer({ name: 'tracing-settings', value: { hostedEnabled: false }, updatedAt: 100 }, NOW)).toBe(
      true,
    );
    expect(settings.offer({ name: 'tracing-settings', value: { hostedEnabled: true }, updatedAt: 100 }, NOW)).toBe(
      false,
    );
    expect(settings.offer({ name: 'tracing-settings', value: { hostedEnabled: true }, updatedAt: 50 }, NOW)).toBe(
      false,
    );
    expect(settings.get('tracing-settings')?.value).toEqual({ hostedEnabled: false });
    expect(settings.offer({ name: 'tracing-settings', value: { hostedEnabled: true }, updatedAt: 200 }, NOW)).toBe(
      true,
    );
    expect(settings.get('tracing-settings')).toEqual({
      name: 'tracing-settings',
      value: { hostedEnabled: true },
      updatedAt: 200,
    });
  });

  it('numbers every write, so a sync asks only for what changed since', () => {
    const settings = store();
    settings.offer({ name: 'general-settings', value: { maxSteps: 100 }, updatedAt: 1 }, NOW);
    settings.offer({ name: 'appearance-settings', value: { theme: 'dark' }, updatedAt: 1 }, NOW);
    const cursor = settings.cursor();
    expect(cursor).toBe(2);
    expect(settings.changedSince(cursor)).toEqual([]);
    settings.change('general-settings', { maxSteps: 40 }, 1, 500);
    expect(settings.changedSince(cursor).map(record => [record.name, record.value])).toEqual([
      ['general-settings', { maxSteps: 40 }],
    ]);
  });

  it('a change from the window keeps the other fields, and is never older than what it replaces', () => {
    const settings = store();
    settings.offer({ name: 'general-settings', value: { maxSteps: 100, assistantName: 'Ava' }, updatedAt: 9000 }, NOW);
    const changed = settings.change('general-settings', { assistantName: 'Nova' }, 9000, 1000);
    expect(changed.value).toEqual({ maxSteps: 100, assistantName: 'Nova' });
    expect(changed.updatedAt).toBe(9001);
  });

  it('refuses a record the extension never sent, a secret, and one browser’s own state', () => {
    const settings = store();
    expect(() => settings.change('about-you', { facts: [] }, 0, 1)).toThrow(/Open Ava in your browser/);
    expect(() =>
      settings.offer({ name: 'general-settings', value: { nested: { apiKey: 'x' } }, updatedAt: 1 }, NOW),
    ).toThrow(/key or token/);
    settings.offer({ name: 'tts-settings', value: { rate: 1, lastSpokenMessageId: 'm1' }, updatedAt: 1 }, NOW);
    expect(settings.get('tts-settings')?.value).toEqual({ rate: 1 });
  });
});

describe('SettingsStore guards', () => {
  const store = () => new SettingsStore(new DatabaseSync(':memory:'));

  it('refuses a window change made on an older copy, so it never undoes what changed since', () => {
    const settings = store();
    settings.offer({ name: 'about-you', value: { facts: ['a'] }, updatedAt: 10 }, NOW);
    settings.offer({ name: 'about-you', value: { facts: ['a', 'b'] }, updatedAt: 20 }, NOW);
    expect(() => settings.change('about-you', { facts: [] }, 10, 30)).toThrow(/changed in your browser/);
    expect(settings.change('about-you', { facts: ['b'] }, 20, 30).value).toEqual({ facts: ['b'] });
  });

  it('counts a time from the future as now, so a wrong clock cannot win every later write', () => {
    const settings = store();
    settings.offer({ name: 'ava-core', value: { purpose: 'x' }, updatedAt: NOW * 1000 }, NOW);
    expect(settings.get('ava-core')?.updatedAt).toBe(NOW);
    expect(settings.offer({ name: 'ava-core', value: { purpose: 'y' }, updatedAt: NOW + 1 }, NOW + 5)).toBe(true);
  });

  it('the window may turn tracing off but not on, nor lift the cap, nor set a wrong kind of value', () => {
    const settings = store();
    settings.offer(
      { name: 'tracing-settings', value: { hostedEnabled: true, captureContent: false }, updatedAt: 1 },
      NOW,
    );
    settings.offer({ name: 'general-settings', value: { dailyCostCapUsd: 5, maxSteps: 10 }, updatedAt: 1 }, NOW);
    expect(settings.change('tracing-settings', { hostedEnabled: false }, 1, 2).value.hostedEnabled).toBe(false);
    expect(() => settings.change('tracing-settings', { captureContent: true }, 2, 3)).toThrow(/Chrome/);
    expect(() => settings.change('general-settings', { dailyCostCapUsd: 0 }, 1, 3)).toThrow(/cap/);
    expect(() => settings.change('general-settings', { maxSteps: 1e9 }, 1, 3)).toThrow(/between/);
    expect(() => settings.change('general-settings', { maxSteps: '7' }, 1, 3)).toThrow(/between/);
    expect(settings.change('general-settings', { dailyCostCapUsd: 12 }, 1, 3).value.dailyCostCapUsd).toBe(12);
  });

  it('the window changes only the fields of the newer records it shows, with values of the right kind', () => {
    const settings = store();
    settings.offer({ name: 'meeting-settings', value: { liveCaptions: true, autoNotes: true }, updatedAt: 1 }, NOW);
    settings.offer({ name: 'inbox-settings', value: { speakUp: true, quietHoursStart: null }, updatedAt: 1 }, NOW);
    settings.offer({ name: 'whatsapp-remote-settings', value: { quietStart: '22:00' }, updatedAt: 1 }, NOW);
    // Reading his tabs, the wake word and turning live captions on stay in Chrome
    expect(() => settings.change('inbox-settings', { watchGmail: true }, 1, 2)).toThrow(/Chrome/);
    expect(() => settings.change('meeting-settings', { wakeWord: true }, 1, 2)).toThrow(/Chrome/);
    expect(settings.change('meeting-settings', { liveCaptions: false }, 1, 2).value.liveCaptions).toBe(false);
    expect(() => settings.change('meeting-settings', { liveCaptions: true }, 2, 3)).toThrow(/Chrome/);
    expect(() => settings.change('meeting-settings', { summaryEverySeconds: 'x' }, 2, 3)).toThrow(/whole number/);
    expect(() => settings.change('whatsapp-remote-settings', { quietStart: 5 }, 1, 2)).toThrow(/time/);
    expect(() => settings.change('whatsapp-remote-settings', { notify: { spam: true } }, 1, 2)).toThrow(/each kind/);
    expect(settings.change('inbox-settings', { quietHoursStart: '23:30' }, 1, 2).value.quietHoursStart).toBe('23:30');
    expect(settings.change('inbox-settings', { quietHoursStart: null }, 2, 3).value.quietHoursStart).toBeNull();
  });

  it('refuses a change that makes the record too large', () => {
    const settings = store();
    settings.offer({ name: 'about-you', value: { facts: [] }, updatedAt: 1 }, NOW);
    const big = Array.from({ length: 30 }, () => 'x'.repeat(15_000));
    expect(() => settings.change('about-you', { facts: big }, 1, 2)).toThrow(/too large/);
  });
});

describe('settings routes', () => {
  let test: Awaited<ReturnType<typeof startTestBrain>>;
  afterEach(async () => test?.stop());

  it('the extension sends and takes; the window lists and changes; neither uses the other’s route', async () => {
    test = await startTestBrain();
    const app = test.brain.desktopToken;
    const desktop = (path: string, body: unknown = {}) =>
      test.api(path, { method: 'POST', origin: null, token: app, body: JSON.stringify(body) });
    const sync = (body: unknown) => test.api(SETTINGS_ROUTES.sync, { method: 'POST', body: JSON.stringify(body) });
    await test.pair();

    // Before the extension sent anything, the window has nothing to change
    expect(
      (await desktop(DESKTOP_SETTINGS_ROUTES.set, { name: 'tracing-settings', changes: {}, base: 0 })).status,
    ).toBe(404);

    const first = settingsSyncReplySchema.parse(
      await (
        await sync({
          since: 0,
          records: [
            { name: 'tracing-settings', value: { hostedEnabled: false, captureContent: false }, updatedAt: 0 },
            {
              name: 'appearance-settings',
              value: { theme: 'dark', textScale: 100, density: 'comfortable' },
              updatedAt: 0,
            },
          ],
        })
      ).json(),
    );
    expect(first.records.map(record => record.name).sort()).toEqual(['appearance-settings', 'tracing-settings']);

    // A record from a newer extension is skipped; the ones this Brain knows are still taken
    const newer = await sync({
      since: first.cursor,
      records: [
        { name: 'a-record-from-later', value: { on: true }, updatedAt: 0 },
        { name: 'tracing-settings', value: { hostedEnabled: false, captureContent: false }, updatedAt: 0 },
      ],
    });
    expect(newer.status).toBe(200);

    // His click in the window
    const set = await desktop(DESKTOP_SETTINGS_ROUTES.set, {
      name: 'appearance-settings',
      changes: { theme: 'light' },
      base: 0,
    });
    expect(set.status).toBe(200);
    expect(desktopSettingsSetReplySchema.parse(await set.json()).record.value).toMatchObject({ theme: 'light' });
    const list = desktopSettingsListReplySchema.parse(await (await desktop(DESKTOP_SETTINGS_ROUTES.list)).json());
    expect(list.records).toHaveLength(2);

    // The extension's next tick takes only that one; its own older copy, sent at the same time, loses
    const next = settingsSyncReplySchema.parse(
      await (
        await sync({
          since: first.cursor,
          records: [{ name: 'appearance-settings', value: { theme: 'system' }, updatedAt: 1 }],
        })
      ).json(),
    );
    expect(next.records).toEqual([expect.objectContaining({ name: 'appearance-settings' })]);
    expect(next.records[0].value).toMatchObject({ theme: 'light' });
    expect(next.cursor).toBeGreaterThan(first.cursor);

    // An unknown record is never kept (skipped, as from a newer extension); a secret; the wrong token
    const unknown = await sync({ since: 0, records: [{ name: 'llm-api-keys', value: {}, updatedAt: 1 }] });
    expect(unknown.status).toBe(200);
    expect(settingsSyncReplySchema.parse(await unknown.json()).records.map(record => record.name)).not.toContain(
      'llm-api-keys',
    );
    expect(
      (await desktop(DESKTOP_SETTINGS_ROUTES.set, { name: 'tracing-settings', changes: { token: 'x' }, base: 0 }))
        .status,
    ).toBe(400);
    expect((await desktop(SETTINGS_ROUTES.sync, { since: 0, records: [] })).status).toBe(403);
    expect((await test.api(DESKTOP_SETTINGS_ROUTES.list, { method: 'POST', body: JSON.stringify({}) })).status).toBe(
      403,
    );
  });
});
