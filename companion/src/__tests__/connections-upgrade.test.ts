import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DESKTOP_CONNECTIONS_ROUTES,
  DESKTOP_WORK_ROUTES,
  desktopConnectionsHealthReplySchema,
  desktopConnectionsReplySchema,
  desktopInboxViewReplySchema,
} from '@protocol';
import { boot, CONNECTOR, layout, MODEL, NUMBER, seed } from './upgrade/connections';

/**
 * Connections survive an update (#12): build N sets up every connection, build N+1 opens the same data and each one
 * is still set up and working, with nothing filed in the Inbox. In CI the seed stage runs in the previous build's
 * checkout (AVA_UPGRADE_STAGE=seed) and this build checks it (AVA_UPGRADE_STAGE=check, same AVA_UPGRADE_ROOT);
 * locally both run here, one after the other.
 */
const stage = process.env.AVA_UPGRADE_STAGE ?? 'both';
const given = process.env.AVA_UPGRADE_ROOT;
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function check(paths: ReturnType<typeof layout>) {
  const token = readFileSync(paths.token, 'utf8');
  const brain = await boot(paths, 'build-n-plus-1', true);
  try {
    // The extension's pairing still holds: it keeps its token over an update of Ava Brain
    const pushed = await brain.api('/v1/connections/push', { mirror: null }, token);
    expect(pushed.status).toBe(200);
    // WhatsApp links again from its saved login, as Baileys does
    await new Promise(resolve => setTimeout(resolve, 20));

    const read = desktopConnectionsReplySchema.parse(
      await (await brain.desktop(DESKTOP_CONNECTIONS_ROUTES.read)).json(),
    );
    expect(read.mirror?.connectors.map(item => item.id)).toEqual([CONNECTOR.id]);
    expect(read.mirror?.calendar.macEnabled).toBe(true);
    expect(read.vaults.chosen).toMatchObject({ name: 'Test Vault', usable: true });
    expect(read.calendar.access).toBe('granted');
    expect(read.whatsapp).toMatchObject({ state: 'linked', number: NUMBER });
    const model = await (await brain.desktop('/desktop/v1/model')).json();
    expect(model).toMatchObject({ model: MODEL });

    const health = desktopConnectionsHealthReplySchema.parse(
      await (await brain.desktop(DESKTOP_CONNECTIONS_ROUTES.health, { fresh: true })).json(),
    );
    const states = Object.fromEntries(health.items.map(item => [item.id, `${item.state}: ${item.line}`]));
    expect(states).toEqual({
      browser: expect.stringMatching(/^ok:/),
      obsidian: expect.stringMatching(/^ok:/),
      calendar: expect.stringMatching(/^ok:/),
      ollama: expect.stringMatching(/^ok:/),
      docker: expect.stringMatching(/^ok:/),
      whatsapp: expect.stringMatching(/^ok:/),
    });
    const inbox = desktopInboxViewReplySchema.parse(await (await brain.desktop(DESKTOP_WORK_ROUTES.inboxList)).json());
    expect(inbox.items.filter(item => item.place === 'connections')).toEqual([]);
  } finally {
    await brain.stop();
  }
}

describe('connections across an update', () => {
  it.runIf(stage === 'both')('build N+1 keeps every connection build N set up, and each one works', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ava-upgrade-'));
    roots.push(root);
    const paths = layout(root);
    await seed(paths, 'build-n');
    await check(paths);
  });

  it.runIf(stage === 'seed' && !!given)('seeds the folder with this build (the previous one, in CI)', async () => {
    await seed(layout(given!), 'build-n');
  });

  it.runIf(stage === 'check' && !!given)('checks the folder the previous build seeded', async () => {
    await check(layout(given!));
  });
});
