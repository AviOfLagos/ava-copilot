import type { ConnectorRecord, SuppressedAddress, ToolPolicy } from '@extension/storage';
import { MAIL_STOP_BATCH } from '@src/shared/lib/protocol/companion';
import type { AvaConnector, AvaConnectorTool, MailStopRequest } from '@src/shared/lib/protocol/companion';
import { hashTools } from '../integrations/fingerprint';
import type { HashedTool, ListedTool } from '../integrations/fingerprint';

/**
 * The Ava app's own connectors in the extension (docs/desktop-app.md §7.13). When the browser is paired with Ava
 * Brain, each of them is a connector here (kind `companion`, id `ava-<id>`), with the tools he allowed in the app and
 * his choice for each. Calls go through Ava Brain, which keeps the sign-in: no secret comes to the browser. Plain
 * code; the wiring is in ava-connectors-wire.ts.
 */

export const AVA_PREFIX = 'ava-';

export const avaRecordId = (id: string) => `${AVA_PREFIX}${id}`;

/** The app's id of a connector that came from it, or null for the browser's own. */
export function avaIdOf(connector: Pick<ConnectorRecord, 'id' | 'kind'>): string | null {
  return connector.kind === 'companion' && connector.id.startsWith(AVA_PREFIX)
    ? connector.id.slice(AVA_PREFIX.length)
    : null;
}

export function toListed(tool: AvaConnectorTool): ListedTool {
  return {
    name: tool.name,
    ...(tool.title ? { title: tool.title } : {}),
    description: tool.description,
    inputSchema: tool.inputSchema,
    ...(tool.annotations ? { annotations: tool.annotations } : {}),
  };
}

/**
 * The state here for the app's state. Never "disabled" (that is his own switch in Chrome) and never "needs_auth" (the
 * browser cannot sign in to it): signing in and turning it off happen in the app, and the words say so. Null while
 * the app is still connecting: nothing changes.
 */
export function stateOf(connector: AvaConnector): Pick<ConnectorRecord, 'status' | 'lastError'> | null {
  switch (connector.status) {
    case 'connected':
      return { status: 'connected', lastError: null };
    case 'connecting':
      return null;
    case 'needs_auth':
      return { status: 'error', lastError: 'Sign in to it in the Ava app.' };
    case 'disabled':
      return { status: 'error', lastError: 'Turned off in the Ava app.' };
    case 'error':
      return {
        status: 'error',
        lastError: `In the Ava app: ${connector.lastError ?? 'it is not working.'}`.slice(0, 300),
      };
  }
}

export interface AvaConnectorsState {
  // Connectors that came here once: one he removed in Chrome stays away
  seen: string[];
  // Ava Brain's hash of each tool as last listed, by `<record id>:<tool>`; sent back with every call
  hashes?: Record<string, string>;
  // The newest do-not-write entry already given to Ava Brain (#79): its time, and its address for a tie
  mailStopsAt?: number;
  mailStopsEmail?: string;
}
export const DEFAULT_AVA_CONNECTORS_STATE: AvaConnectorsState = { seen: [], hashes: {} };

export interface AvaConnectorsStore {
  list(): Promise<ConnectorRecord[]>;
  put(record: ConnectorRecord): Promise<void>;
  remove(id: string): Promise<void>;
  // Decide inside one transaction, so a switch or choice he makes in Chrome meanwhile is never overwritten
  updateAppState(
    id: string,
    changes: Pick<ConnectorRecord, 'status' | 'lastError'> & Partial<ConnectorRecord>,
  ): Promise<void>;
  applyAppListing(
    connectorId: string,
    listed: HashedTool[],
    now: number,
    appPolicy: Record<string, ToolPolicy>,
    changes: Partial<ConnectorRecord>,
  ): Promise<unknown>;
}

export interface AvaConnectorsDeps {
  // What the app offers now; throws when Ava Brain does not answer (then nothing changes here)
  fetch: () => Promise<AvaConnector[]>;
  store: AvaConnectorsStore;
  workspaceIds: () => Promise<string[]>;
  getState: () => Promise<AvaConnectorsState>;
  setState: (state: AvaConnectorsState) => Promise<void>;
  now: () => number;
}

/** One paired tick: brings the app's connectors, their state and his choices here. */
export async function syncAvaConnectors(deps: AvaConnectorsDeps): Promise<void> {
  const offered = await deps.fetch();
  const state = { ...DEFAULT_AVA_CONNECTORS_STATE, ...(await deps.getState()) };
  const records = new Map(
    (await deps.store.list()).filter(record => avaIdOf(record) !== null).map(record => [record.id, record]),
  );
  const seen = new Set(state.seen);
  const hashes = { ...state.hashes };
  const now = deps.now();

  for (const connector of offered) {
    const id = avaRecordId(connector.id);
    let record = records.get(id);
    records.delete(id);
    if (!record) {
      // He removed it here: it stays away
      if (seen.has(id)) continue;
      record = {
        id,
        name: connector.name,
        kind: 'companion',
        url: null,
        authKind: 'none',
        secretRef: null,
        workspaceIds: await deps.workspaceIds(),
        status: 'error',
        toolPolicy: {},
        lastError: 'Ava is connecting to it.',
        createdAt: now,
        updatedAt: now,
        catalogId: null,
        credential: null,
        toolsCheckedAt: null,
        serverInfo: null,
      };
      await deps.store.put(record);
      seen.add(id);
    }
    const next = stateOf(connector);
    if (!next) continue;
    // His own switch in Chrome stays as he set it: the store keeps "disabled" inside its transaction
    if (next.status !== 'connected') {
      if (record.name !== connector.name || record.status !== next.status || record.lastError !== next.lastError) {
        await deps.store.updateAppState(id, { name: connector.name, status: next.status, lastError: next.lastError });
      }
      continue;
    }
    const hashed = await hashTools(connector.tools.map(toListed));
    await deps.store.applyAppListing(
      id,
      hashed,
      now,
      Object.fromEntries(connector.tools.map(tool => [tool.name, tool.askFirst ? 'approve' : 'read'] as const)),
      { name: connector.name, status: 'connected', lastError: null, lastErrorKind: null, toolsCheckedAt: now },
    );
    for (const key of Object.keys(hashes)) if (key.startsWith(`${id}:`)) delete hashes[key];
    for (const tool of connector.tools) if (tool.hash) hashes[`${id}:${tool.name}`] = tool.hash;
  }

  // Gone from the app: gone from here
  for (const id of records.keys()) {
    await deps.store.remove(id);
    seen.delete(id);
    for (const key of Object.keys(hashes)) if (key.startsWith(`${id}:`)) delete hashes[key];
  }
  for (const id of [...seen]) if (!offered.some(item => avaRecordId(item.id) === id)) seen.delete(id);
  await deps.setState({ seen: [...seen], hashes });
}

/**
 * The browser is no longer paired with Ava Brain (or it refused the token): the app's connectors go from here, so
 * the model is never offered a tool that cannot be called. Pairing again brings them back.
 */
export async function forgetAvaConnectors(
  deps: Pick<AvaConnectorsDeps, 'store' | 'getState' | 'setState'>,
): Promise<void> {
  const ours = (await deps.store.list()).filter(record => avaIdOf(record) !== null);
  for (const record of ours) await deps.store.remove(record.id);
  const state = await deps.getState();
  if (ours.length || state.seen.length || Object.keys(state.hashes ?? {}).length) {
    await deps.setState({ seen: [], hashes: {} });
  }
}

/**
 * Gives Ava Brain the browser's do-not-write list (#79): every agent's email goes through Ava Brain and is checked
 * against its list, so one list holds both. Only what was added since the last time, a batch a tick.
 */
export interface MailStopsCursor {
  at: number;
  email: string;
}

/** Entries after the cursor, ordered by time then address, so entries sharing a time are never skipped. */
export function mailStopsAfter(rows: readonly SuppressedAddress[], since: MailStopsCursor, limit: number) {
  return rows
    .filter(row => row.at > since.at || (row.at === since.at && row.email > since.email))
    .sort((a, b) => a.at - b.at || (a.email < b.email ? -1 : a.email > b.email ? 1 : 0))
    .slice(0, limit);
}

export async function pushMailStops(deps: {
  since: () => Promise<MailStopsCursor>;
  newer: (since: MailStopsCursor, limit: number) => Promise<SuppressedAddress[]>;
  send: (request: MailStopRequest) => Promise<unknown>;
  done: (cursor: MailStopsCursor) => Promise<void>;
}): Promise<void> {
  const since = await deps.since();
  const batch = await deps.newer(since, MAIL_STOP_BATCH);
  if (!batch.length) return;
  await deps.send({
    requestId: crypto.randomUUID(),
    stops: batch.map(item => ({ address: item.email, why: item.why, at: item.at })),
  });
  const last = batch[batch.length - 1];
  await deps.done({ at: last.at, email: last.email });
}
