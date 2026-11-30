import { beforeEach, describe, expect, it, vi } from 'vitest';

const stub = await vi.hoisted(async () => {
  const { installChromeStub } = await import('./chrome-stub');
  return installChromeStub();
});

import { AppError } from '@extension/shared';
import type { CompanionClient } from '../client';
import { brainSettingsStore, brainStatusStore, DEFAULT_BRAIN_SETTINGS } from '../state';
import { pairQuietly, refreshStatus } from '../status';

const health = (docker: Record<string, unknown> = {}) => ({
  ok: true,
  protocol: 1,
  version: '0.1.0',
  companionId: 'mac-1',
  uptimeMs: 1,
  docker: { state: 'up', message: 'Docker is running.', version: '29', imageReady: true, ...docker },
  engine: { kind: 'eve', state: 'ready', message: null },
  mcp: [{ name: 'notes', state: 'ready', tools: 2, error: null }],
  workflows: { active: 1, running: 0 },
});

function fakeClient(answer: () => Promise<unknown>) {
  const unpair = vi.fn(async () => {});
  return { client: { health: answer, unpair } as unknown as CompanionClient, unpair };
}

describe('refreshStatus', () => {
  beforeEach(async () => {
    stub.local.clear();
    await brainSettingsStore.set({ ...DEFAULT_BRAIN_SETTINGS, paired: true, companionId: 'mac-1' });
  });

  it('is unpaired until paired, without asking the Mac', async () => {
    await brainSettingsStore.update({ paired: false });
    const { client } = fakeClient(async () => {
      throw new Error('should not be called');
    });
    expect((await refreshStatus(client)).state).toBe('unpaired');
  });

  it('is online with what the Mac reports, and says when Docker needs starting', async () => {
    const online = await refreshStatus(fakeClient(async () => health()).client);
    expect(online).toMatchObject({ state: 'online', message: null, version: '0.1.0', mcp: [{ name: 'notes' }] });
    const down = await refreshStatus(
      fakeClient(async () =>
        health({
          state: 'down',
          imageReady: false,
          message: 'Docker is not running. Start Docker Desktop, then try again.',
        }),
      ).client,
    );
    expect(down).toMatchObject({
      state: 'online',
      message: 'Docker is not running. Start Docker Desktop, then try again.',
    });
    expect((await brainStatusStore.getStatus()).docker?.state).toBe('down');
  });

  it('is offline when Ava Brain does not answer', async () => {
    const status = await refreshStatus(
      fakeClient(async () => {
        throw new AppError('network', 'Ava Brain is not running on your Mac. Start it, then try again.');
      }).client,
    );
    expect(status).toMatchObject({
      state: 'offline',
      message: 'Ava Brain is not running on your Mac. Start it, then try again.',
    });
  });

  it('unpairs when the Mac no longer knows this browser', async () => {
    const { client, unpair } = fakeClient(async () => {
      throw new AppError('auth', 'Pair again.', { status: 401 });
    });
    const status = await refreshStatus(client);
    expect(status.state).toBe('unpaired');
    expect((await brainSettingsStore.getSettings()).paired).toBe(false);
    expect(unpair).toHaveBeenCalled();
  });

  it('notices a different companion on the same port', async () => {
    const status = await refreshStatus(fakeClient(async () => ({ ...health(), companionId: 'someone-else' })).client);
    expect(status).toMatchObject({ state: 'error' });
  });
});

describe('pairQuietly', () => {
  const pairing = (companionId: string, reachable = true) => {
    const unpair = vi.fn(async () => {});
    const autoPair = vi.fn(async () => ({ ok: true, token: 't', companionId, version: '0.1.0', protocol: 1 }));
    const client = { reachable: async () => reachable, autoPair, unpair } as unknown as CompanionClient;
    return { client, autoPair, unpair };
  };
  beforeEach(async () => {
    stub.local.clear();
    await brainSettingsStore.set({ ...DEFAULT_BRAIN_SETTINGS });
  });

  it('leaves a browser with no Ava app on the Mac as it is: unpaired, asking nothing of it', async () => {
    const none = pairing('mac-1', false);
    const health = vi.fn(async () => {
      throw new Error('should not be called');
    });
    expect(await pairQuietly(none.client)).toBe(false);
    expect((await refreshStatus({ health } as unknown as CompanionClient)).state).toBe('unpaired');
    expect(health).not.toHaveBeenCalled();
    expect(none.autoPair).not.toHaveBeenCalled();
    expect(await brainSettingsStore.getSettings()).toMatchObject({ paired: false, unpairedByUser: false });
  });

  it('never pairs a browser that was never paired: the first time is his click', async () => {
    const first = pairing('mac-1');
    expect(await pairQuietly(first.client)).toBe(false);
    expect(first.autoPair).not.toHaveBeenCalled();
    expect((await brainSettingsStore.getSettings()).paired).toBe(false);
  });

  it('pairs again by itself only with the same Ava Brain', async () => {
    await brainSettingsStore.update({ companionId: 'mac-1' });
    const other = pairing('someone-else');
    expect(await pairQuietly(other.client)).toBe(false);
    expect(other.unpair).toHaveBeenCalled();
    expect(await brainSettingsStore.getSettings()).toMatchObject({ paired: false, companionId: 'mac-1' });
    expect((await brainStatusStore.getStatus()).state).toBe('error');

    expect(await pairQuietly(pairing('mac-1').client)).toBe(true);
  });

  it('never pairs after he unpaired by hand, nor when nothing answers', async () => {
    await brainSettingsStore.update({ companionId: 'mac-1' });
    const quiet = pairing('mac-1', false);
    expect(await pairQuietly(quiet.client)).toBe(false);
    expect(quiet.autoPair).not.toHaveBeenCalled();
    await brainSettingsStore.update({ unpairedByUser: true });
    const asked = pairing('mac-1');
    expect(await pairQuietly(asked.client)).toBe(false);
    expect(asked.autoPair).not.toHaveBeenCalled();
  });
});
