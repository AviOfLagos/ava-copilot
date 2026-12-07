import { calendarSettingsStore, db, obsidianSyncStore, obsidianVaultStore, workspaceStore } from '@extension/storage';
import { createStorage } from '@extension/storage/lib/base/base';
import { StorageEnum } from '@extension/storage/lib/base/enums';
import type { ConnectionsChange } from '@src/shared/lib/protocol/companion';
import { companionClient } from '../companion/client';
import { dispatchCommand } from '../registry';
import { buildConnectionsMirror, ConnectionsSync, DEFAULT_CONNECTIONS_SYNC_STATE } from './connections-sync';
import type { ConnectionsSyncState } from './connections-sync';
import { diagnosticSummary } from '../diagnostics/ring';
import { loadRing } from '../diagnostics/store';

// What was last sent to Ava Brain, and his changes to tell it of (desktop-port, connections)
const stateStorage = createStorage<ConnectionsSyncState>('desktop-connections-sync', DEFAULT_CONNECTIONS_SYNC_STATE, {
  storageEnum: StorageEnum.Local,
  liveUpdate: false,
});

/**
 * Runs one of the panel's own commands (conn_*, obsidian_*), so a change from the app gets the same checks and does
 * the same things as his click in the panel. Throws the command's error sentence.
 */
async function run(message: Record<string, unknown>): Promise<Record<string, unknown>> {
  let reply: Record<string, unknown> = {};
  const found = await dispatchCommand(message, {
    requestId: crypto.randomUUID(),
    reply: answer => {
      reply = answer;
    },
  });
  if (!found) throw new Error('This browser’s Ava Copilot cannot make that change yet. Update it.');
  if (reply.type === 'error') throw new Error(typeof reply.error === 'string' ? reply.error : 'It did not work.');
  return reply;
}

async function apply(change: ConnectionsChange): Promise<void> {
  switch (change.kind) {
    case 'connector-add': {
      // Made already (a tick that stopped before it said so): not a second one
      if ((await db.connectors.toArray()).some(item => item.url === new URL(change.url).href)) return;
      const workspaceId = await workspaceStore.getDefaultWorkspaceId().catch(() => null);
      await run({
        type: 'conn_add',
        name: change.name,
        url: change.url,
        authKind: change.authKind,
        workspaceIds: workspaceId ? [workspaceId] : [],
      });
      return;
    }
    case 'connector-enabled':
      await run({ type: 'conn_update', id: change.id, enabled: change.enabled });
      return;
    case 'connector-remove':
      if (await db.connectors.get(change.id)) await run({ type: 'conn_remove', id: change.id });
      return;
    case 'tool-policy':
      await run({
        type: 'conn_tool_policy',
        id: change.id,
        tool: change.tool,
        hash: change.hash,
        policy: change.policy,
      });
      return;
    case 'calendar': {
      // The Mac's Calendar through the panel's command, which reads it again at once
      if (change.macEnabled !== undefined || change.macCalendarIds !== undefined) {
        await run({
          type: 'calendar_mac_settings',
          macEnabled: change.macEnabled,
          macCalendarIds: change.macCalendarIds,
        });
      }
      const reminders = Object.fromEntries(
        Object.entries({ reminders: change.reminders, remindMinutes: change.remindMinutes }).filter(
          ([, value]) => value !== undefined,
        ),
      );
      if (Object.keys(reminders).length) await calendarSettingsStore.updateSettings(reminders);
      return;
    }
    case 'obsidian': {
      if (change.vault) {
        const setting = await obsidianVaultStore.getSetting();
        if (setting.source !== 'brain' || setting.vaultId !== change.vault.id) {
          await run({ type: 'obsidian_use', path: change.vault.path });
        }
      } else if (change.vault === null && (await obsidianVaultStore.getSetting()).source === 'brain') {
        await run({ type: 'obsidian_disconnect' });
      }
      if (change.readNotes !== undefined) await run({ type: 'obsidian_read_notes', on: change.readNotes });
      return;
    }
  }
}

export const connectionsSync = new ConnectionsSync({
  read: async () => {
    const [connectors, fingerprints, calendar, obsidian, obsidianSync] = await Promise.all([
      db.connectors.toArray(),
      db.toolFingerprints.toArray(),
      calendarSettingsStore.getSettings(),
      obsidianVaultStore.getSetting(),
      obsidianSyncStore.getState(),
    ]);
    return buildConnectionsMirror({ connectors, fingerprints, calendar, obsidian, obsidianSync, now: Date.now() });
  },
  // The diagnostics ring rides along (#177), so Ava Keys' get_status can say what failed quietly
  push: async request =>
    companionClient.connectionsPush({
      ...request,
      diagnostics: diagnosticSummary(await loadRing().catch(() => []), Date.now()),
    }),
  apply,
  getState: async () => ({ ...DEFAULT_CONNECTIONS_SYNC_STATE, ...(await stateStorage.get()) }),
  setState: state => stateStorage.set(state),
  now: Date.now,
});
