import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Extensions only load in Chrome for Testing or Chromium; branded Chrome ignores --load-extension
export function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  const builds = fs.existsSync(cache)
    ? fs
        .readdirSync(cache)
        .filter(name => /^chromium-\d+$/.test(name))
        .sort()
        .reverse()
    : [];
  for (const build of builds) {
    for (const arch of ['chrome-mac-arm64', 'chrome-mac', 'chrome-mac-x64']) {
      const exe = path.join(
        cache,
        build,
        arch,
        'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      );
      if (fs.existsSync(exe)) return exe;
    }
  }
  throw new Error('No Chrome for Testing found. Set CHROME_PATH to a Chrome for Testing or Chromium binary.');
}

/**
 * Starts a browser with the built extension loaded and its model pointed at the mock. The first-run
 * setup is marked done unless `{ onboarding: true }` asks to see it; `{ model: false }` starts with no model at all,
 * as a fresh install does. `{ args }` adds browser flags.
 */
export async function launchExtension(mock, { onboarding = false, model = true, args = [], workspaces = false } = {}) {
  if (!fs.existsSync(path.join(dist, 'manifest.json'))) {
    throw new Error('dist/ is missing. Run `pnpm build` first.');
  }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'avi-copilot-e2e-'));
  const browser = await puppeteer.launch({
    executablePath: findChrome(),
    // Tab audio capture needs a real window; E2E_HEADED=1 shows one
    headless: !process.env.E2E_HEADED,
    userDataDir: profile,
    // Tall enough for the whole fixture: the agent is only shown the elements in view
    defaultViewport: { width: 1100, height: 1700 },
    // A pipe and unsafe extension debugging let tests press the toolbar button (Extensions.triggerAction)
    pipe: true,
    args: [
      `--disable-extensions-except=${dist}`,
      `--load-extension=${dist}`,
      '--no-first-run',
      '--enable-unsafe-extension-debugging',
      // Ubuntu's runners refuse Chrome's sandbox (user namespaces): only in CI, never on a person's machine
      ...(process.env.CI ? ['--no-sandbox'] : []),
      '--autoplay-policy=no-user-gesture-required',
      // Silent by default: the voice tests speak scripted answers ("All clear today.") that would otherwise come out of
      // the machine's speakers. Pages still produce the audio, so playback checks still measure it. E2E_AUDIBLE=1 to hear.
      ...(process.env.E2E_AUDIBLE ? [] : ['--mute-audio']),
      // A fake microphone for the voice tests; it breaks tab capture, so only those tests use it
      ...(process.env.E2E_FAKE_MIC ? ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] : []),
      // A recording played as the microphone, on a loop: the wake word test says "Hey Ava" with it
      // (the audio service's sandbox would not let it read the file, and it would play silence)
      ...(process.env.E2E_FAKE_AUDIO_FILE
        ? [
            `--use-file-for-fake-audio-capture=${process.env.E2E_FAKE_AUDIO_FILE}`,
            '--disable-features=AudioServiceSandbox',
          ]
        : []),
      // A test's own flags (the screen picker's auto-select, for one)
      ...args,
    ],
  });

  // Our service worker is the one whose manifest has a side panel
  let extensionId = null;
  for (let attempt = 0; attempt < 40 && !extensionId; attempt++) {
    for (const target of browser.targets().filter(t => t.type() === 'service_worker')) {
      const worker = await target.worker();
      const hasPanel = await worker.evaluate(() => Boolean(chrome.runtime.getManifest().side_panel)).catch(() => false);
      if (hasPanel) {
        extensionId = new URL(target.url()).host;
        // A test browser never raises a real notification: it reaches the Notification Center of the Mac the tests
        // run on (src/background/notices/os.ts). Set at once, before the tests make anything worth a notification.
        await worker.evaluate(() => chrome.storage.local.set({ 'os-notifications-held': true }));
      }
    }
    if (!extensionId) await sleep(250);
  }
  if (!extensionId) throw new Error('The extension did not start');

  const origin = `chrome-extension://${extensionId}`;
  const options = await browser.newPage();
  await options.goto(`${origin}/options.html`);
  await options.evaluate(
    async (baseUrl, onboarding, withModel, withWorkspaces) => {
      // The workspaces the tests were written against. A build without VITE_SEED_PROFILE=avi (CI's, and every
      // user's) seeds one "My Workspace" instead, so the tests set their own; `{ workspaces: true }` asks for them; otherwise the
      // build's own seed
      const seededWorkspaces = {
        items: [
          {
            id: 'nexprove',
            name: 'Nexprove',
            about: 'My company.',
            keywords: ['nexprove', 'next prove'],
            accounts: {},
          },
          {
            id: 'tech-ember-fest',
            name: 'Tech Ember Fest',
            about: 'The Tech Ember Fest event.',
            keywords: ['tech ember', 'techember', 'tech ember fest'],
            accounts: {},
          },
          { id: 'ellum-ai', name: 'Ellum AI', about: '', keywords: ['ellum', 'ellum ai'], accounts: {} },
        ].map(item => ({ ...item, createdAt: Date.now() })),
        seeded: true,
        defaultWorkspaceId: 'nexprove',
        defaultWorkspaceMigrated: true,
      };
      const model = { provider: 'mock', modelName: 'scripted' };
      const models = {
        'llm-api-keys': {
          providers: {
            mock: {
              name: 'mock',
              type: 'custom_openai',
              apiKey: 'test',
              baseUrl,
              modelNames: ['scripted'],
              createdAt: Date.now(),
            },
          },
        },
        'agent-models': { agents: { navigator: model, planner: model } },
      };
      await chrome.storage.local.set({
        // The first-run setup would cover the panel; only the onboarding test sees it
        ...(onboarding ? {} : { onboarding: { completedAt: 1 } }),
        // No morning brief of its own in the middle of a test; the brief test makes one
        'brief-settings': { enabled: false },
        // As above, again: no test may reach the real Notification Center
        'os-notifications-held': true,
        ...(withModel ? models : {}),
        ...(withWorkspaces ? { workspaces: seededWorkspaces } : {}),
      });
    },
    mock.baseUrl,
    onboarding,
    model,
    workspaces,
  );

  return {
    browser,
    origin,
    // The page the harness set storage up from: the full-page Settings, which the panel's links also reuse
    options,
    /** Opens the full-page Settings at a page or section (`#voice/engines`) in a tab of its own. */
    async openSettings(hash = '', viewport = { width: 1280, height: 900 }) {
      const page = await browser.newPage();
      await page.setViewport(viewport);
      await page.goto(`${origin}/options.html${hash}`);
      await page.waitForSelector('[data-settings-section]', { timeout: 15000 });
      return page;
    },
    /** The Settings tab a panel link opened (or moved) to `hash`, once it is there and drawn. */
    async settingsTab(hash, timeout = 10000) {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const pages = await browser.pages();
        const page = pages.find(item => item.url() === `${origin}/options.html${hash}`);
        if (page) {
          await page.waitForSelector('[data-settings-section]', { timeout });
          return page;
        }
        await sleep(150);
      }
      throw new Error(`No Settings tab at ${hash}`);
    },
    /** Clicks the button whose text or label is `label` on a page. */
    async clickOn(page, label) {
      await page.evaluate(label => {
        const button = [...document.querySelectorAll('button')].find(b => {
          const text = b.innerText.trim();
          return text === label || text.startsWith(`${label}\n`) || b.getAttribute('aria-label') === label;
        });
        if (!button) throw new Error(`No button "${label}"`);
        button.click();
      }, label);
    },
    /** Sets which commit kinds ask for confirmation. */
    async setConfirm(confirm) {
      await options.evaluate(async confirm => {
        await chrome.storage.local.set({ 'gate-settings': { confirm } });
      }, confirm);
    },
    /** Writes extension storage directly, e.g. to set up usage or settings for a test. */
    setStorage: items => options.evaluate(items => chrome.storage.local.set(items), items),
    getStorage: key => options.evaluate(async key => (await chrome.storage.local.get(key))[key], key),
    removeStorage: keys => options.evaluate(keys => chrome.storage.local.remove(keys), keys),
    async close() {
      await browser.close();
      fs.rmSync(profile, { recursive: true, force: true });
    },
  };
}

/**
 * One task run: the fixture page in the active tab, and the side panel driven from a second tab.
 */
export async function openSession(extension, mock, query = '') {
  const web = await extension.browser.newPage();
  await web.goto(mock.fixtureUrl + query);
  const panel = await extension.browser.newPage();
  const panelErrors = [];
  panel.on('pageerror', error => panelErrors.push(String(error)));
  await panel.goto(`${extension.origin}/sidepanel.html`);
  await panel.waitForSelector('textarea');
  // The agent acts on the active tab
  await web.bringToFront();

  const panelText = async () => (await panel.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ');

  const session = {
    web,
    panel,
    panelErrors,
    panelText,
    /** Types a task into the panel and sends it, with this session's page as the active tab. */
    async send(task) {
      await session.web.bringToFront();
      await panel.evaluate(text => {
        const input = document.querySelector('textarea');
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, text);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }, task);
      await sleep(200);
      await panel.evaluate(() => {
        [...document.querySelectorAll('button')]
          .find(button => button.innerText.trim() === 'Send' || button.getAttribute('aria-label') === 'Send')
          .click();
      });
    },
    /**
     * Opens the profile menu at the foot of the drawer. Radix opens it on keydown (a synthetic click does
     * not), and its exit animation needs animation frames, so the panel comes to the front first.
     */
    async openAccountMenu() {
      await panel.bringToFront();
      await panel.evaluate(() => {
        const button = document.querySelector('[aria-label="Account menu"]');
        if (!button) throw new Error('No button "Account menu"');
        button.focus();
        button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      });
    },
    /** Opens Knowledge base from the profile menu. */
    async openKnowledge() {
      await session.click('Menu');
      await session.openAccountMenu();
      await session.click('Knowledge base');
      await panel.waitForSelector('[role="tablist"][aria-label="Knowledge base"]', { timeout: 10000 });
    },
    /** Waits for the confirm card and returns its text. */
    async waitForCard(timeout = 30000) {
      const card = await panel.waitForSelector('[role="alertdialog"]', { timeout }).catch(async error => {
        // Say what the panel showed instead, so a failure explains itself
        throw new Error(`${error.message}. Panel shows: ${(await panelText()).slice(0, 600)}`);
      });
      return (await card.evaluate(el => el.innerText)).replace(/\s+/g, ' ');
    },
    /** Clicks a button on the confirm card. Confirming a commit takes a second click. */
    async answer(label) {
      await panel.evaluate(label => {
        const card = document.querySelector('[role="alertdialog"]');
        [...card.querySelectorAll('button')].find(button => button.innerText.trim() === label).click();
      }, label);
      await sleep(50);
      await panel.evaluate(() => {
        const card = document.querySelector('[role="alertdialog"]');
        [...(card?.querySelectorAll('button') ?? [])]
          .find(button => button.innerText.trim() === 'Click again to confirm')
          ?.click();
      });
    },
    /** Waits until the task has ended, one way or another, and returns the panel text. */
    async waitForEnd(timeout = 60000) {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const text = await panelText();
        if (/E2E scenario finished|Task cancell?ed|Task failed/i.test(text)) return text;
        await sleep(300);
      }
      throw new Error(`The task did not end. Panel shows: ${await panelText()}`);
    },
    hasCard: () => panel.evaluate(() => document.querySelector('[role="alertdialog"]') !== null),
    /** Clicks a button in the panel by its visible text or accessible name. */
    async click(label) {
      await panel.evaluate(label => {
        const button = [...document.querySelectorAll('button')].find(b => {
          const text = b.innerText.trim();
          return text === label || text.startsWith(`${label}\n`) || b.getAttribute('aria-label') === label;
        });
        if (!button) throw new Error(`No button "${label}"`);
        button.click();
      }, label);
    },
    events: () => session.web.evaluate(() => window.__events),
    async close() {
      await panel.close();
      await session.web.close();
    },
  };
  return session;
}

/**
 * Reads the threads table straight from the extension's IndexedDB, through an extension page.
 */
export function readThreads(page) {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('avi-copilot');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const all = open.result.transaction('threads').objectStore('threads').getAll();
          all.onsuccess = () => resolve(all.result);
          all.onerror = () => reject(all.error);
        };
      }),
  );
}

/** Waits until a thread whose title contains `text` matches `predicate`, and returns it. */
export async function waitForThread(page, text, predicate = () => true, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const thread = (await readThreads(page)).find(t => t.title.includes(text) && predicate(t));
    if (thread) return thread;
    await sleep(200);
  }
  throw new Error(`No thread "${text}" reached the expected state`);
}

/**
 * Stops the extension's service worker, as Chrome does after 30 seconds idle, then wakes it the
 * way any extension event would.
 */
export async function restartServiceWorker(extension, page) {
  const session = await page.createCDPSession();
  const versions = [];
  session.on('ServiceWorker.workerVersionUpdated', event => versions.push(...event.versions));
  await session.send('ServiceWorker.enable');
  await sleep(300);
  for (const version of versions.filter(
    v => v.scriptURL.startsWith(extension.origin) && v.runningStatus === 'running',
  )) {
    await session.send('ServiceWorker.stopWorker', { versionId: version.versionId });
  }
  await session.detach();
  await sleep(500);
  await page.evaluate(() => chrome.runtime.connect({ name: 'wake' }));

  // Puppeteer holds a new worker until a debugger releases it. Chrome itself never does this, so
  // release it here, or the restarted worker would never run.
  await sleep(500);
  const browserSession = await extension.browser.target().createCDPSession();
  const { targetInfos } = await browserSession.send('Target.getTargets');
  const worker = targetInfos.find(info => info.type === 'service_worker' && info.url.startsWith(extension.origin));
  if (worker) {
    const { sessionId } = await browserSession.send('Target.attachToTarget', {
      targetId: worker.targetId,
      flatten: true,
    });
    await browserSession.connection().session(sessionId).send('Runtime.runIfWaitingForDebugger');
  }
  await browserSession.detach();
}

/**
 * Presses the extension's toolbar button on a page's tab, as the user would. That opens the side
 * panel and lets the extension record the tab. Returns the side panel page.
 */
export async function pressToolbarButton(extension, page) {
  // The click invokes the extension on the tab in front: another open page would take the grant
  await page.bringToFront();
  const session = await extension.browser.target().createCDPSession();
  const { targetInfos } = await session.send('Target.getTargets', { filter: [{ type: 'tab' }] });
  const tab = targetInfos.find(info => info.url === page.url());
  if (!tab) throw new Error(`No tab for ${page.url()}`);
  // The panel is per tab: it opens at sidepanel.html?tab=<id> (src/background/threads/tabPanels.ts). An earlier test's
  // panel may still be open, so wait for one that was not there before the press.
  const isPanel = target => target.url().split('?')[0].endsWith('/sidepanel.html');
  const before = new Set(extension.browser.targets().filter(isPanel));
  await session.send('Extensions.triggerAction', { id: new URL(extension.origin).host, targetId: tab.targetId });
  await session.detach();
  const panel = await extension.browser.waitForTarget(target => isPanel(target) && !before.has(target));
  return panel.asPage();
}

export { sleep };

/**
 * The ids of the notifications the extension would have raised (a test browser only records them, see
 * src/background/notices/os.ts). Asserts on the way that none reached the real Notification Center.
 */
export async function heldNotifications(page) {
  const { held, shown } = await page.evaluate(async () => ({
    held: (await chrome.storage.session.get('os-notifications-held-log'))['os-notifications-held-log'] ?? [],
    shown: Object.keys(await chrome.notifications.getAll()),
  }));
  if (shown.length) throw new Error(`A test raised a real notification: ${shown.join(', ')}`);
  return held.map(entry => entry.id);
}
