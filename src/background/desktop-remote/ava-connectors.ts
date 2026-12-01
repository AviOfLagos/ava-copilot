import type { ConnectorRecord, ToolFingerprint, ToolPolicy } from '@extension/storage';
import type { AvaConnector, AvaConnectorTool } from '@src/shared/lib/protocol/companion';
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
}
export const DEFAULT_AVA_CONNECTORS_STATE: AvaConnectorsState = { seen: [] };

export interface AvaConnectorsStore {
  list(): Promise<ConnectorRecord[]>;
  put(record: ConnectorRecord): Promise<void>;
  update(id: string, changes: Partial<ConnectorRecord>): Promise<ConnectorRecord | undefined>;
  remove(id: string): Promise<void>;
  fingerprints(connectorId: string): Promise<ToolFingerprint[]>;
  applyListing(
    connectorId: string,
    listed: HashedTool[],
    now: number,
    changes: Partial<ConnectorRecord>,
  ): Promise<unknown>;
  approveTools(connectorId: string, choices: { tool: string; hash: string; policy: ToolPolicy }[]): Promise<string[]>;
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
    // His own switch in Chrome stays as he set it
    const status = record.status === 'disabled' ? 'disabled' : next.status;
    if (next.status !== 'connected') {
      if (record.name !== connector.name || record.status !== status || record.lastError !== next.lastError) {
        await deps.store.update(id, { name: connector.name, status, lastError: next.lastError });
      }
      continue;
    }
    const hashed = await hashTools(connector.tools.map(toListed));
    await deps.store.applyListing(id, hashed, now, {
      name: connector.name,
      status,
      lastError: null,
      lastErrorKind: null,
      toolsCheckedAt: now,
    });
    await carryChoices(deps.store, id, connector, hashed);
  }

  // Gone from the app: gone from here
  for (const id of records.keys()) {
    await deps.store.remove(id);
    seen.delete(id);
  }
  for (const id of [...seen]) if (!offered.some(item => avaRecordId(item.id) === id)) seen.delete(id);
  await deps.setState({ seen: [...seen] });
}

/**
 * His choices in the app, here: a tool he allowed there and has not chosen for here takes the app's choice; one that
 * asks first in the app never runs here without asking. A choice he made here is otherwise kept (off stays off).
 */
async function carryChoices(
  store: AvaConnectorsStore,
  id: string,
  connector: AvaConnector,
  hashed: HashedTool[],
): Promise<void> {
  const prints = new Map((await store.fingerprints(id)).map(print => [print.tool, print]));
  const record = (await store.list()).find(item => item.id === id);
  const askFirst = new Map(connector.tools.map(tool => [tool.name, tool.askFirst]));
  const choices: { tool: string; hash: string; policy: ToolPolicy }[] = [];
  for (const tool of hashed) {
    const print = prints.get(tool.name);
    if (!print || print.missing || print.hash !== tool.hash) continue;
    const appPolicy: ToolPolicy = askFirst.get(tool.name) ? 'approve' : 'read';
    if (!print.approved) choices.push({ tool: tool.name, hash: tool.hash, policy: appPolicy });
    else if (appPolicy === 'approve' && record?.toolPolicy[tool.name] === 'read') {
      choices.push({ tool: tool.name, hash: tool.hash, policy: 'approve' });
    }
  }
  if (choices.length) await store.approveTools(id, choices);
}
