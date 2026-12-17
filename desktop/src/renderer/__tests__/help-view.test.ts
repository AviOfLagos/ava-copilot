import { describe, expect, it } from 'vitest';
import { desktopConnectionsReplySchema } from '@protocol';
import type { DesktopConnectionsReply } from '@protocol';
import type { BrainView } from '../../shared/ipc';
import { railItems } from '../rail';
import { listViews } from '../views/registry';
import '../views/register';
import { BROWSER_ONLY, TASKS } from '../views/help/help-content';
import { ago, matchTasks, shownTask, workingLines } from '../views/help/help-status';

// Made-up values only: the repo is public
const on = (changes: Partial<Extract<BrainView, { state: 'on' }>> = {}): BrainView => ({
  state: 'on',
  version: '1.2.3',
  browserOpen: true,
  whatsapp: 'linked',
  queued: 0,
  assistantReady: true,
  ...changes,
});
const NOW = 10 * 3_600_000;
const reply = (changes: Partial<DesktopConnectionsReply> = {}): DesktopConnectionsReply =>
  desktopConnectionsReplySchema.parse({
    ok: true,
    mirror: {
      connectors: [],
      calendar: { macEnabled: false, macCalendarIds: null, icsSet: false, reminders: true, remindMinutes: 5 },
      obsidian: { vaultId: null, name: null, readNotes: true, lastSyncAt: null, lastError: null },
      updatedAt: 1,
    },
    receivedAt: NOW - 30_000,
    pending: [],
    failed: [],
    brain: { version: '1.2.3', startedAt: 0 },
    vaults: { vaults: [], chosen: null },
    calendar: { access: 'granted', calendars: [], message: null },
    whatsapp: {
      state: 'linked',
      qr: null,
      number: '15550100',
      ownerNumber: null,
      message: null,
      queued: 0,
      sentLastHour: 0,
      sendLimitPerHour: 30,
    },
    ...changes,
  });
const connector = (id: string, status: 'connected' | 'needs_auth' | 'error' | 'disabled') => ({
  id,
  name: `Server ${id}`,
  host: 'mcp.example.com',
  kind: 'mcp_http' as const,
  authKind: 'oauth' as const,
  status,
  lastError: null,
  workspaces: 0,
  tools: [],
});

describe('Help view: registration', () => {
  it('is registered once, low in the rail, right above Settings', () => {
    expect(listViews().filter(view => view.id === 'help')).toHaveLength(1);
    const ids = railItems().map(item => item.id);
    expect(ids.at(-1)).toBe('settings');
    expect(ids.at(-2)).toBe('help');
    expect(ids.indexOf('knowledge')).toBeLessThan(ids.indexOf('help'));
  });
});

describe('Help view: what is working', () => {
  it('says only that it is looking, or why Ava Brain is off, before anything else', () => {
    expect(workingLines(null, null, NOW)).toEqual([
      { id: 'brain', label: 'Ava Brain', detail: 'Looking for Ava Brain…', tone: 'off' },
    ]);
    const off = workingLines({ state: 'off', message: 'Ava Brain is not running.' }, reply(), NOW);
    expect(off).toHaveLength(1);
    expect(off[0]).toMatchObject({ id: 'brain', tone: 'off', detail: 'Ava Brain is not running.' });
  });

  it('lists every part, in order, when all is well', () => {
    const lines = workingLines(
      on(),
      reply({
        mirror: {
          ...reply().mirror!,
          calendar: { ...reply().mirror!.calendar, macEnabled: true },
          connectors: [connector('a', 'connected')],
        },
      }),
      NOW,
    );
    expect(lines.map(line => line.id)).toEqual([
      'brain',
      'model',
      'browser',
      'whatsapp',
      'calendar',
      'obsidian',
      'connectors',
    ]);
    expect(lines.filter(line => line.id !== 'obsidian').every(line => line.tone === 'ok')).toBe(true);
    expect(lines.find(line => line.id === 'brain')?.detail).toContain('1.2.3');
  });

  it('points to the view that fixes a part, and only when it needs fixing', () => {
    const lines = workingLines(on({ assistantReady: false }), reply(), NOW);
    expect(lines.find(line => line.id === 'model')).toMatchObject({ tone: 'off', view: 'models' });
    expect(lines.find(line => line.id === 'whatsapp')?.view).toBeUndefined();
    expect(lines.find(line => line.id === 'obsidian')).toMatchObject({ tone: 'off', view: 'connections' });
  });

  it('says when the browser was last seen while it is closed', () => {
    const closed = workingLines(on({ browserOpen: false }), reply({ receivedAt: NOW - 3 * 3_600_000 }), NOW);
    expect(closed.find(line => line.id === 'browser')).toMatchObject({ tone: 'off' });
    expect(closed.find(line => line.id === 'browser')?.detail).toContain('Last seen 3 hours ago');
    const never = workingLines(on({ browserOpen: false }), reply({ receivedAt: null }), NOW);
    expect(never.find(line => line.id === 'browser')?.detail).toContain('has not been paired');
  });

  it('uses amber only for what waits on him: a code to scan, a sign-in, a Calendar ask', () => {
    const scan = reply({ whatsapp: { ...reply().whatsapp, state: 'scan', qr: 'x' } });
    expect(workingLines(on({ whatsapp: 'scan' }), scan, NOW).find(line => line.id === 'whatsapp')?.tone).toBe('hold');
    const ask = reply({ calendar: { access: 'not_determined', calendars: [], message: null } });
    expect(workingLines(on(), ask, NOW).find(line => line.id === 'calendar')?.tone).toBe('hold');
    const signIn = reply({
      mirror: { ...reply().mirror!, connectors: [connector('a', 'connected'), connector('b', 'needs_auth')] },
    });
    const line = workingLines(on(), signIn, NOW).find(item => item.id === 'connectors');
    expect(line).toMatchObject({
      tone: 'hold',
      view: 'connections',
      detail: '1 of 2 connected, 1 needs you to sign in.',
    });
    const broken = reply({ mirror: { ...reply().mirror!, connectors: [connector('a', 'error')] } });
    expect(workingLines(on(), broken, NOW).find(item => item.id === 'connectors')?.tone).toBe('off');
  });

  it('says when the Mac’s Calendar is allowed but turned off', () => {
    const line = workingLines(on(), reply(), NOW).find(item => item.id === 'calendar');
    expect(line).toMatchObject({ tone: 'off', view: 'connections' });
    expect(line?.detail).toContain('turned off');
  });

  it('leaves out what only the Connections reply knows, rather than guess, when it could not be read', () => {
    const lines = workingLines(on({ whatsapp: 'not_linked' }), null, NOW);
    expect(lines.map(line => line.id)).toEqual(['brain', 'model', 'browser', 'whatsapp']);
    expect(lines.at(-1)).toMatchObject({ tone: 'off', view: 'connections' });
  });

  it('names a vault and its error', () => {
    const mirror = reply().mirror!;
    const named = reply({ mirror: { ...mirror, obsidian: { ...mirror.obsidian, vaultId: 'v', name: 'Notes' } } });
    expect(workingLines(on(), named, NOW).find(line => line.id === 'obsidian')).toMatchObject({ tone: 'ok' });
    const failed = reply({
      mirror: { ...mirror, obsidian: { ...mirror.obsidian, vaultId: 'v', name: 'Notes', lastError: 'Folder gone' } },
    });
    expect(workingLines(on(), failed, NOW).find(line => line.id === 'obsidian')).toMatchObject({
      tone: 'off',
      detail: 'Notes: Folder gone',
    });
  });

  it('says how long ago in plain words', () => {
    expect(ago(30_000)).toBe('just now');
    expect(ago(5 * 60_000)).toBe('5 minutes ago');
    expect(ago(3 * 3_600_000)).toBe('3 hours ago');
    expect(ago(3 * 86_400_000)).toBe('3 days ago');
  });
});

describe('Help view: how do I…', () => {
  it('keeps the extension’s list, in its order', () => {
    expect(TASKS.map(task => task.id)).toEqual([
      'task',
      'voice',
      'wake',
      'notes',
      'call',
      'pastmeeting',
      'calendar',
      'ask',
      'save',
      'skill',
      'find',
      'manage',
      'models',
      'cap',
      'confirm',
      'form',
      'popout',
      'today',
      'workflows',
      'inbox',
      'agents',
      'connectors',
      'defaultWorkspace',
      'readAloud',
    ]);
  });

  it('offers "Take me there" only for a view in this build, and falls back for a wave 2 one', () => {
    const registered = new Set(['inbox', 'models']);
    const inbox = shownTask(
      TASKS.find(task => task.id === 'inbox')!,
      registered,
    );
    expect(inbox.go).toBe('inbox');
    const settings = shownTask(
      TASKS.find(task => task.id === 'readAloud')!,
      registered,
    );
    expect(settings.go).toBe('settings');
    const workflows = shownTask(
      TASKS.find(task => task.id === 'workflows')!,
      registered,
    );
    expect(workflows).toMatchObject({ go: null, browser: true, where: 'In the browser: Workflows, from the drawer' });
    const later = shownTask(
      TASKS.find(task => task.id === 'workflows')!,
      new Set(['workflows']),
    );
    expect(later).toMatchObject({ go: 'workflows', where: 'Workflows' });
    const meeting = shownTask(
      TASKS.find(task => task.id === 'pastmeeting')!,
      new Set(['knowledge']),
    );
    expect(meeting).toMatchObject({ go: 'knowledge', browser: false });
    const browserOnly = shownTask(
      TASKS.find(task => task.id === 'wake')!,
      registered,
    );
    expect(browserOnly).toMatchObject({ go: null, browser: true });
  });

  it('every task points somewhere: a view here, or the browser', () => {
    for (const task of TASKS) expect(Boolean(task.view) || task.browser).toBe(true);
    expect(BROWSER_ONLY.length).toBeGreaterThan(0);
  });

  it('finds tasks by every word, in the question or the answer', () => {
    const shown = TASKS.map(task => shownTask(task, new Set()));
    expect(matchTasks(shown, 'whatsapp')).toEqual([]);
    expect(matchTasks(shown, 'CALENDAR connect').map(task => task.id)).toEqual(['calendar']);
    expect(matchTasks(shown, '').length).toBe(TASKS.length);
  });
});

describe('Help › Report a problem', () => {
  it('opens GitHub’s forms with the app’s version filled in, and nothing else of his', async () => {
    const { appVersionLine, issueUrl } = await import('../views/help/feedback');
    expect(appVersionLine('0.3.1', '0.3.1')).toBe('Ava app 0.3.1');
    expect(appVersionLine('0.3.1', '0.3.0')).toBe('Ava app 0.3.1 (Ava Brain 0.3.0)');
    expect(appVersionLine('0.3.1', null)).toBe('Ava app 0.3.1');
    const bug = new URL(issueUrl('bug', { version: 'Ava app 0.3.1' }));
    expect(bug.origin + bug.pathname).toBe('https://github.com/AviOfLagos/ava-copilot/issues/new');
    expect(Object.fromEntries(bug.searchParams)).toEqual({
      template: 'bug_report.yml',
      version: 'Ava app 0.3.1',
      browser: 'Ava app on macOS',
    });
    expect(new URL(issueUrl('idea', { version: 'x' })).searchParams.get('template')).toBe('feature_request.yml');
  });
});
