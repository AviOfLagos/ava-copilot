import { toAppError } from '@extension/shared';
import type { CompanionClient } from './client';
import { brainSettingsStore, brainStatusStore } from './state';
import type { BrainStatus } from './state';

/**
 * Asks Ava Brain how it is and keeps the answer for the shell and Settings. Never throws: a companion
 * that is not running is a status ("offline"), not an error; one that no longer knows this browser
 * (its token was revoked on the Mac) unpairs it here too.
 */
export async function refreshStatus(
  client: CompanionClient,
  options: { fresh?: boolean; manual?: boolean; now?: () => number } = {},
): Promise<BrainStatus> {
  const now = options.now ?? Date.now;
  const settings = await brainSettingsStore.getSettings();
  if (!settings.paired) return brainStatusStore.update({ state: 'unpaired', checkedAt: now(), message: null });
  try {
    const health = await client.health({ fresh: options.fresh, bypassBreaker: options.manual });
    if (settings.companionId && health.companionId !== settings.companionId) {
      return brainStatusStore.update({
        state: 'error',
        checkedAt: now(),
        message: 'A different Ava Brain answers on this port. Pair again.',
      });
    }
    const dockerProblem = health.docker.state !== 'up' || !health.docker.imageReady;
    return brainStatusStore.update({
      state: 'online',
      checkedAt: now(),
      message: dockerProblem ? health.docker.message : null,
      version: health.version,
      docker: health.docker,
      engine: health.engine,
      mcp: health.mcp,
    });
  } catch (error) {
    const appError = toAppError(error);
    if (appError.kind === 'auth' && appError.status === 401) {
      await brainSettingsStore.update({ paired: false });
      await client.unpair().catch(() => {});
      return brainStatusStore.update({
        state: 'unpaired',
        checkedAt: now(),
        message: 'Ava Brain no longer knows this browser. Pair again.',
        docker: null,
        engine: null,
        mcp: [],
      });
    }
    return brainStatusStore.update({
      state:
        appError.kind === 'network' || appError.kind === 'unavailable' || appError.kind === 'timeout'
          ? 'offline'
          : 'error',
      checkedAt: now(),
      message: appError.message,
    });
  }
}

/**
 * Pairs again by itself with the Ava Brain this browser was paired with (docs/desktop-app.md §7.11): after Ava Brain
 * was reset, or its token was lost, there is no code to type. Something else could listen on the port and pretend to be
 * Ava Brain, and a paired Ava Brain can ask for a key from Chrome, so the first pairing stays his click ("Connect" in
 * the setup list) and only that same Ava Brain (its companionId) is paired again by itself; another one waits for his
 * click. Never after he unpaired by hand. True when it paired.
 */
export async function pairQuietly(
  client: Pick<CompanionClient, 'reachable' | 'autoPair' | 'unpair'>,
  now: () => number = Date.now,
): Promise<boolean> {
  const settings = await brainSettingsStore.getSettings();
  if (settings.paired || settings.unpairedByUser || !settings.companionId) return false;
  if (!(await client.reachable().catch(() => false))) return false;
  let reply: Awaited<ReturnType<CompanionClient['autoPair']>>;
  try {
    reply = await client.autoPair();
  } catch {
    // Automatic pairing is off on that Mac, or it did not answer: the setup list offers his click
    return false;
  }
  if (reply.companionId !== settings.companionId) {
    // Its token goes again, here and there
    await client.unpair().catch(() => {});
    await brainStatusStore.update({
      state: 'error',
      checkedAt: now(),
      message: 'A different Ava Brain answers on this port. Pair again if it is yours.',
    });
    return false;
  }
  await brainSettingsStore.update({ paired: true, companionId: reply.companionId, pairedAt: now() });
  return true;
}
