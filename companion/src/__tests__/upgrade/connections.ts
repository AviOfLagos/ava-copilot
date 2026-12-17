import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMPANION_EXTENSION_ORIGIN } from '@protocol';
import { createBrain } from '../../app';
import { memoryLogger } from '../../log';
import type { KeychainAdapter } from '../../backup/secrets';
import type { KeyStore } from '../../workflows/keys';
import type { WaDriver, WaEvents } from '../../whatsapp/driver';
import { dockerUp, fakeRunner, testConfig } from '../helpers';

/**
 * The connections upgrade test (#12), in two stages that may run in two different builds: `seed` sets up every
 * connection with build N, `boot` opens the same folder with build N+1. CI runs `seed` in the previous build's checkout
 * (.github/workflows/ci.yml, "Connections survive an update"), so this file must keep working with the build before
 * it: use only createBrain, the test helpers and HTTP routes, never a new export.
 *
 * Everything is a stand-in: a made-up vault, Calendar answers, Docker, an Ollama that lists one model, a WhatsApp
 * driver, and a Keychain kept in a file (the real one survives an update; an in-memory one would not). No real account.
 */

export const NUMBER = '15550001234';
export const MODEL = { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2' };
export const CONNECTOR = {
  id: 'c1',
  name: 'Notes server',
  host: 'mcp.example.com',
  kind: 'mcp_http',
  authKind: 'oauth',
  status: 'connected',
  lastError: null,
  workspaces: 1,
  tools: [],
};
export const MIRROR = {
  connectors: [CONNECTOR],
  calendar: { macEnabled: true, macCalendarIds: null, icsSet: false, reminders: true, remindMinutes: 10 },
  obsidian: { vaultId: null, name: null, readNotes: true, lastSyncAt: null, lastError: null },
  updatedAt: 1,
};

/** The folders one upgrade run uses, under `root`: his data, a home with a vault, and the stand-in Keychain. */
export function layout(root: string) {
  const home = join(root, 'home');
  const vault = join(home, 'Test Vault');
  mkdirSync(join(vault, '.obsidian'), { recursive: true });
  const obsidianConfig = join(home, 'obsidian.json');
  writeFileSync(obsidianConfig, JSON.stringify({ vaults: { v1: { path: vault, ts: 1 } } }));
  const data = join(root, 'data');
  mkdirSync(data, { recursive: true });
  return { home, vault, obsidianConfig, data, keychain: join(root, 'keychain.json'), token: join(root, 'token.txt') };
}

function fileMap(path: string) {
  const read = (): Record<string, string> => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {});
  return {
    get: (key: string) => read()[key] ?? null,
    set: (key: string, value: string) => writeFileSync(path, JSON.stringify({ ...read(), [key]: value })),
    delete: (key: string) => {
      const all = read();
      delete all[key];
      writeFileSync(path, JSON.stringify(all));
    },
  };
}

/** A WhatsApp that is linked once `link()` is called, and, with saved credentials, links again on its own at start. */
class StandInWhatsApp implements WaDriver {
  events: WaEvents | null = null;
  constructor(private readonly saved: boolean) {}
  async start(events: WaEvents) {
    this.events = events;
    if (this.saved) setTimeout(() => events.ready({ number: NUMBER, selfIds: [`${NUMBER}@c.us`] }), 0);
  }
  async sendText() {
    return 'sent-1';
  }
  async logout() {}
  async stop() {}
  link() {
    this.events!.qr('2@pairing-string');
    this.events!.ready({ number: NUMBER, selfIds: [`${NUMBER}@c.us`] });
  }
}

const calendarGranted = JSON.stringify({
  status: 3,
  calendars: [{ id: 'cal-work', title: 'Work', account: 'test' }],
  events: [],
  truncated: false,
});

/** Starts Ava Brain as build `build` on the layout's folders, with stand-ins for everything outside it. */
export async function boot(paths: ReturnType<typeof layout>, build: string, whatsappSaved: boolean) {
  const keychainFile = fileMap(paths.keychain);
  const keychain: KeychainAdapter = {
    async get(account) {
      return keychainFile.get(`backup:${account}`);
    },
    async set(account, value) {
      keychainFile.set(`backup:${account}`, value);
    },
  };
  const keys: KeyStore = {
    async set(ref, key) {
      keychainFile.set(`key:${ref}`, key);
    },
    async get(ref) {
      return keychainFile.get(`key:${ref}`);
    },
    async delete(ref) {
      keychainFile.delete(`key:${ref}`);
    },
  };
  const whatsapp = new StandInWhatsApp(whatsappSaved);
  const run = fakeRunner(call => (call.command.endsWith('osascript') ? { stdout: calendarGranted } : dockerUp(call)));
  const ollama = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith('http://127.0.0.1:11434/'))
      return new Response(JSON.stringify({ data: [{ id: 'llama3.2:latest' }] }), {
        headers: { 'content-type': 'application/json' },
      });
    throw new Error(`No network in the upgrade test: ${url}`);
  }) as typeof fetch;
  const brain = await createBrain(
    { ...testConfig(paths.data), version: build },
    {
      log: memoryLogger(),
      run,
      keys,
      keychain,
      engine: null,
      build,
      home: paths.home,
      obsidianConfig: paths.obsidianConfig,
      obsidianSystemRoots: [],
      platform: 'darwin',
      fetch: ollama,
      whatsappDriver: () => whatsapp,
    },
  );
  const port = await brain.start();
  const base = `http://127.0.0.1:${port}`;
  const post = (path: string, body: unknown, token: string | null, origin: string | null) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: {
        'Content-Type': 'application/json',
        ...(origin ? { Origin: origin } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
  return {
    brain,
    whatsapp,
    // As the extension, with its pairing token
    api: (path: string, body: unknown = {}, token: string | null = null) =>
      post(path, body, token, COMPANION_EXTENSION_ORIGIN),
    // As the Ava app's window
    desktop: (path: string, body: unknown = {}) => post(path, body, brain.desktopToken, null),
    stop: () => brain.stop(),
  };
}

/** Build N: pairs the extension and sets up every connection. Returns the extension's pairing token. */
export async function seed(paths: ReturnType<typeof layout>, build: string): Promise<string> {
  const brain = await boot(paths, build, false);
  try {
    const expectOk = async (what: string, response: Promise<Response>) => {
      const answer = await response;
      if (!answer.ok) throw new Error(`${what}: ${answer.status} ${await answer.text()}`);
      return answer.json() as Promise<Record<string, unknown>>;
    };
    const code = await brain.brain.pairing.createCode();
    const paired = await expectOk('pair', brain.api('/v1/pair', { code, client: 'upgrade-test' }));
    const token = String(paired.token);
    await expectOk('connectors', brain.api('/v1/connections/push', { mirror: MIRROR }, token));
    await expectOk(
      'vault',
      brain.api('/v1/obsidian/choose', { requestId: 'upgrade-vault-1', path: paths.vault }, token),
    );
    await expectOk('model', brain.desktop('/desktop/v1/model/set', { requestId: 'upgrade-model-1', model: MODEL }));
    await expectOk('whatsapp', brain.desktop('/desktop/v1/connections/whatsapp', { action: 'link', confirmed: true }));
    brain.whatsapp.link();
    writeFileSync(paths.token, token);
    return token;
  } finally {
    await brain.stop();
  }
}
