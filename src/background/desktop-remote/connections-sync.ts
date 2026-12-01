import { connectorToolState, effectiveToolPolicy, toolClaimsReadOnly } from '@extension/storage';
import type {
  CalendarSettingsConfig,
  ConnectorRecord,
  ObsidianSyncState,
  ObsidianVaultSetting,
  ToolFingerprint,
} from '@extension/storage';
import { MIRROR_CONNECTORS_MAX, MIRROR_TOOLS_MAX } from '@src/shared/lib/protocol/companion';
import type {
  ConnectionsChange,
  ConnectionsMirror,
  ConnectionsPushReply,
  ConnectionsPushRequest,
} from '@src/shared/lib/protocol/companion';

/**
 * The extension's connections in the Ava app (docs/desktop-port.md §3, connections): a picture of its connectors and
 * their tools, its calendar and vault choices for Ava Brain (never a token, a connector's full address or the iCal
 * address), and his changes from the app made here through the same commands the panel sends. Plain code; the wiring
 * is in connections-wire.ts.
 */

export interface ConnectionsInputs {
  connectors: ConnectorRecord[];
  fingerprints: ToolFingerprint[];
  calendar: CalendarSettingsConfig;
  obsidian: ObsidianVaultSetting;
  obsidianSync: ObsidianSyncState;
  now: number;
}

const hostOf = (url: string | null) => {
  try {
    return url ? new URL(url).host : null;
  } catch {
    return null;
  }
};
const clip = (text: string | null | undefined, max: number) => (text ? text.slice(0, max) : null);

export function buildConnectionsMirror(inputs: ConnectionsInputs): ConnectionsMirror {
  const { calendar, obsidian, obsidianSync } = inputs;
  return {
    // The app's own connectors (kind companion, from ava-connectors.ts) are the app's already: not sent back
    connectors: inputs.connectors
      .filter(connector => connector.kind !== 'companion')
      .slice(0, MIRROR_CONNECTORS_MAX)
      .map(connector => ({
        id: connector.id,
        name: connector.name.slice(0, 200),
        host: hostOf(connector.url),
        kind: connector.kind,
        authKind: connector.authKind,
        status: connector.status,
        lastError: clip(connector.lastError, 300),
        workspaces: connector.workspaceIds.length,
        tools: inputs.fingerprints
          .filter(print => print.connectorId === connector.id)
          .sort((a, b) => a.tool.localeCompare(b.tool))
          .slice(0, MIRROR_TOOLS_MAX)
          .map(print => ({
            tool: print.tool.slice(0, 128),
            title: clip(print.title, 200),
            description: (print.description ?? '').slice(0, 400),
            hash: print.hash,
            state: connectorToolState(print),
            policy: effectiveToolPolicy(connector, print),
            readOnly: toolClaimsReadOnly(print),
          })),
      })),
    calendar: {
      macEnabled: calendar.macEnabled,
      macCalendarIds: calendar.macCalendarIds,
      icsSet: Boolean(calendar.icsUrl.trim()),
      reminders: calendar.reminders,
      remindMinutes: Math.max(0, Math.min(120, Math.round(calendar.remindMinutes))),
    },
    obsidian: {
      vaultId: obsidian.source === 'brain' ? obsidian.vaultId : null,
      name: obsidian.source === 'brain' ? clip(obsidian.name, 200) : null,
      readNotes: obsidian.readNotes,
      lastSyncAt: obsidianSync.lastSyncAt,
      lastError: clip(obsidianSync.lastError, 300),
    },
    updatedAt: inputs.now,
  };
}

export interface ConnectionsSyncState {
  sentHash: string | null;
  sentAt: number;
  // Changes made here, and ones that could not be, to tell Ava Brain on the next push
  ack: string[];
  failed: { id: string; message: string }[];
}
export const DEFAULT_CONNECTIONS_SYNC_STATE: ConnectionsSyncState = { sentHash: null, sentAt: 0, ack: [], failed: [] };

export const CONNECTIONS_READ_MS = 10_000;
export const CONNECTIONS_RESEND_MS = 60_000;

export interface ConnectionsSyncDeps {
  read: () => Promise<ConnectionsMirror>;
  push: (request: ConnectionsPushRequest) => Promise<ConnectionsPushReply>;
  // Makes his change the way the panel would; throws a plain sentence when it cannot
  apply: (change: ConnectionsChange) => Promise<void>;
  getState: () => Promise<ConnectionsSyncState>;
  setState: (state: ConnectionsSyncState) => Promise<void>;
  now: () => number;
}

const hashOf = (mirror: ConnectionsMirror) => JSON.stringify({ ...mirror, updatedAt: 0 });

export class ConnectionsSync {
  private readAt = 0;
  private dirty = true;
  private last: ConnectionsMirror | null = null;
  // A tick still making a slow change (adding a connector reads its tools): the next one waits, so nothing is made twice
  private running = false;

  constructor(private readonly deps: ConnectionsSyncDeps) {}

  /** One paired tick: send the picture when it changed (or a minute passed), and make his changes from the app. */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.once();
    } finally {
      this.running = false;
    }
  }

  private async once(): Promise<void> {
    const now = this.deps.now();
    const state = { ...DEFAULT_CONNECTIONS_SYNC_STATE, ...(await this.deps.getState()) };
    if (this.dirty || !this.last || now - this.readAt >= CONNECTIONS_READ_MS) {
      this.last = await this.deps.read();
      this.readAt = now;
      this.dirty = false;
    }
    const hash = hashOf(this.last);
    const send = hash !== state.sentHash || now - state.sentAt >= CONNECTIONS_RESEND_MS;
    const reply = await this.deps.push({ mirror: send ? this.last : null, ack: state.ack, failed: state.failed });
    const next: ConnectionsSyncState = {
      sentHash: send ? hash : state.sentHash,
      sentAt: send ? now : state.sentAt,
      ack: [],
      failed: [],
    };
    for (const queued of reply.changes) {
      try {
        await this.deps.apply(queued.change);
        next.ack.push(queued.id);
      } catch (error) {
        const message = error instanceof Error && error.message ? error.message : 'The browser could not make it.';
        next.failed.push({ id: queued.id, message: message.slice(0, 300) });
      }
      this.dirty = true;
    }
    await this.deps.setState(next);
  }
}
