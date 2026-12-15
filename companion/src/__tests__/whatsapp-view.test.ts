import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DESKTOP_WHATSAPP_ROUTES, desktopWhatsAppReplySchema } from '@protocol';
import { startTestBrain, tempDir } from './helpers';

describe('WhatsApp settings in the app', () => {
  let test: Awaited<ReturnType<typeof startTestBrain>>;
  let home: ReturnType<typeof tempDir> | null = null;
  afterEach(async () => {
    await test?.stop();
    home?.remove();
  });

  const desktop = async (path: string, body: unknown = {}) =>
    test.api(path, { method: 'POST', origin: null, token: test.brain.desktopToken, body: JSON.stringify(body) });
  const ok = async (path: string, body: unknown = {}) => {
    const response = await desktop(path, body);
    expect(response.status).toBe(200);
    return desktopWhatsAppReplySchema.parse(await response.json());
  };

  it('reads every part, and lets no one new in without his second click', async () => {
    const made = tempDir();
    home = { path: realpathSync(made.path), remove: made.remove };
    const folder = join(home.path, 'Documents', 'Shared');
    mkdirSync(folder, { recursive: true });
    test = await startTestBrain({ home: home.path });

    const first = await ok(DESKTOP_WHATSAPP_ROUTES.read);
    expect(first.folders).toEqual([]);
    expect(first.codes).toEqual([]);
    expect(first.status.state).toEqual(expect.any(String));

    // Widening without the second click is refused, and nothing changed
    expect((await desktop(DESKTOP_WHATSAPP_ROUTES.folders, { action: 'add', path: folder })).status).toBe(403);
    expect((await desktop(DESKTOP_WHATSAPP_ROUTES.codes, { action: 'create', hours: 24 })).status).toBe(403);
    expect((await desktop(DESKTOP_WHATSAPP_ROUTES.owner, { number: '4915112345678' })).status).toBe(403);
    expect(
      (await desktop(DESKTOP_WHATSAPP_ROUTES.groups, { action: 'on', groupId: 'w_0123456789abcdef' })).status,
    ).toBe(403);
    // Answering anyone in a group, or a workspace's knowledge in one, needs it too; going quieter does not
    const group = { groupId: 'w_0123456789abcdef' };
    expect((await desktop(DESKTOP_WHATSAPP_ROUTES.groups, { action: 'mode', mode: 'answer', ...group })).status).toBe(
      403,
    );
    expect(
      (await desktop(DESKTOP_WHATSAPP_ROUTES.groups, { action: 'workspace', workspaceId: 'ws-1', ...group })).status,
    ).toBe(403);
    // More answers an hour too
    expect(
      (await desktop(DESKTOP_WHATSAPP_ROUTES.groups, { action: 'limits', repliesPerHour: 20, ...group })).status,
    ).toBe(403);
    // Past the second click, an unknown group is the only problem
    expect((await desktop(DESKTOP_WHATSAPP_ROUTES.groups, { action: 'mode', mode: 'quiet', ...group })).status).toBe(
      404,
    );
    const read = await ok(DESKTOP_WHATSAPP_ROUTES.read);
    expect(read.folders).toEqual([]);
    expect(read.workspaces).toEqual([]);
    expect(read.ownAccount).toBe(true);

    // With it
    const added = await ok(DESKTOP_WHATSAPP_ROUTES.folders, { action: 'add', path: folder, confirmed: true });
    expect(added.folders).toEqual([{ path: '~/Documents/Shared', confirmed: false }]);
    const coded = await ok(DESKTOP_WHATSAPP_ROUTES.codes, { action: 'create', hours: 24, confirmed: true });
    expect(coded.codes).toHaveLength(1);

    // Narrowing needs no second click
    const revoked = await ok(DESKTOP_WHATSAPP_ROUTES.codes, { action: 'revoke', code: coded.codes[0].code });
    expect(revoked.codes).toEqual([]);
    const removed = await ok(DESKTOP_WHATSAPP_ROUTES.folders, { action: 'remove', path: added.folders[0].path });
    expect(removed.folders).toEqual([]);
    // Clearing his other number narrows too
    expect((await ok(DESKTOP_WHATSAPP_ROUTES.owner, { number: null })).status.ownerNumber).toBeNull();
  });

  it('is the window’s alone: the extension’s token is refused', async () => {
    test = await startTestBrain();
    await test.pair();
    const response = await test.api(DESKTOP_WHATSAPP_ROUTES.read, { method: 'POST', body: '{}' });
    expect(response.status).not.toBe(200);
  });
});
