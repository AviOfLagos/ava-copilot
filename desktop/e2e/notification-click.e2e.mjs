// The Ava window's notification clicks and ava:// links land on the item (src/renderer/views/focus.ts). The built
// window (pnpm build) runs in Chrome for Testing with a stand-in for the bridge, so no Ava Brain, no Electron and no
// real notification is involved: the stand-in Notification records each one, and the test clicks it.
//   cd desktop && pnpm build && node --test e2e/notification-click.e2e.mjs
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { findChrome } from '../../e2e/harness.mjs';

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'renderer');
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
};

let server;
let browser;
let base;

before(async () => {
  if (!fs.existsSync(path.join(dist, 'index.html')))
    throw new Error('desktop/dist/renderer is missing. Run `pnpm build` in desktop/ first.');
  server = http.createServer((request, response) => {
    const file = path.join(dist, decodeURIComponent(new URL(request.url, 'http://x').pathname));
    if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(response);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}/index.html`;
  browser = await puppeteer.launch({ executablePath: findChrome(), headless: true, args: ['--no-first-run'] });
});

after(async () => {
  await browser?.close();
  server?.close();
});

// Made-up records only: the repo is public
const item = (id, extra = {}) => ({
  id,
  title: id,
  body: '',
  kind: 'message',
  from: 'system',
  status: 'unread',
  priority: 'high',
  date: null,
  updatedAt: Date.now(),
  pending: false,
  ...extra,
});

/** The window, with the bridge standing in for Electron and Ava Brain, and Notification recording what it shows. */
async function openWindow(inbox) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 900 });
  await page.evaluateOnNewDocument(initial => {
    window.__inbox = initial;
    window.__appearance = { theme: 'dark', textScale: 100, density: 'comfortable' };
    window.__shown = [];
    window.__linkListeners = [];
    window.__focused = 0;
    // A driven window raises no notification at all (views/notify.ts). Here Notification is the stand-in below,
    // which shows nothing, so the window is told it is not driven and the click path can be tested
    Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });
    window.Notification = class {
      constructor(title, options) {
        this.title = title;
        this.options = options;
        window.__shown.push(this);
      }
    };
    const replies = {
      '/desktop/v1/inbox/list': () => ({
        ok: true,
        importedAt: Date.now(),
        live: false,
        items: window.__inbox,
        unread: window.__inbox.filter(i => i.status === 'unread').length,
        approvals: 0,
      }),
      '/desktop/v1/inbox/set': () => ({ ok: true }),
    };
    const known = {
      brainStatus: async () => ({
        state: 'on',
        version: '0.0.0',
        browserOpen: false,
        whatsapp: 'off',
        queued: 0,
        assistantReady: true,
      }),
      ready: async () => ({ firstRun: false }),
      replies: async () => ({ replies: [], restarted: false }),
      systemDark: async () => false,
      appearance: async () => window.__appearance,
      view: async (route, body) => {
        if (route === '/desktop/v1/inbox/set') {
          window.__inbox = window.__inbox.map(entry =>
            entry.id === body.id ? { ...entry, status: body.status } : entry,
          );
        }
        const reply = replies[route];
        return reply ? { ok: true, data: reply() } : { ok: false, message: 'Not in this test.' };
      },
      onOpenTarget: listener => {
        window.__linkListeners.push(listener);
        return () => {};
      },
      focusWindow: async () => {
        window.__focused += 1;
      },
      onLive: () => () => {},
      onTextSize: () => () => {},
      onSystemTheme: () => () => {},
    };
    window.ava = new Proxy(known, {
      // Anything else answers "nothing", as a bridge with Ava Brain closed does
      get: (target, name) => (name in target ? target[name] : async () => null),
    });
  }, inbox);
  await page.goto(base);
  await page.waitForFunction(() => document.querySelector('nav, aside, [role="navigation"]'), { timeout: 15000 });
  return page;
}

/** New items arrive after the first read (which only learns what is there), and the next read raises a notice. */
async function noticeFor(page, items) {
  // The Inbox register's first read has happened when the badge loop ran once
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 300)));
  await page.evaluate(next => {
    window.__inbox = [...window.__inbox, ...next];
  }, items);
  // Its reads come every 15 s; time is not faked, so the test waits for one
  await page.waitForFunction(() => window.__shown.length > 0, { timeout: 20000, polling: 200 });
  return page.evaluate(() => ({ title: window.__shown[0].title, tag: window.__shown[0].options.tag }));
}

test('a notification’s click opens that Inbox item, with its action focused', async () => {
  const page = await openWindow([item('old', { status: 'read', priority: 'normal' })]);
  const notice = await noticeFor(page, [
    item('system|needs:run-1:login', { title: 'Sign in needed: Post the update' }),
  ]);
  assert.equal(notice.tag, 'inbox:system|needs:run-1:login');
  await page.evaluate(() => window.__shown[0].onclick());
  await page.waitForFunction(() => document.querySelector('[data-item-id="system|needs:run-1:login"].work-marked'), {
    timeout: 10000,
  });
  const landed = await page.evaluate(() => ({
    heading: document.querySelector('.work-detail h1')?.textContent,
    focused: document.activeElement?.textContent?.trim(),
    windowForward: window.__focused,
  }));
  assert.equal(landed.heading, 'Sign in needed: Post the update');
  assert.equal(landed.focused, 'Mark done');
  assert.equal(landed.windowForward, 1);
  await page.close();
});

test('an ava:// link to an item that is gone says so and shows what is unread', async () => {
  const page = await openWindow([item('still-here', { title: 'Still waiting' })]);
  await page.evaluate(() =>
    window.__linkListeners.forEach(listener => listener({ view: 'inbox', id: 'answered-already' })),
  );
  await page.waitForFunction(() => document.body.innerText.includes('That item is not in the Inbox any more'), {
    timeout: 10000,
  });
  const shown = await page.evaluate(() => ({
    list: document.querySelector('ul[aria-label="Inbox"]')?.innerText ?? '',
    unreadOn: document.querySelector('button[aria-pressed="true"]')?.textContent,
  }));
  assert.match(shown.list, /Still waiting/);
  assert.equal(shown.unreadOn, 'Unread');
  await page.close();
});

test('an ava:// link only shows its item: it is not marked read, and no action is one key away', async () => {
  const page = await openWindow([item('from-a-link', { title: 'Opened by a link' })]);
  await page.evaluate(() => window.__linkListeners.forEach(listener => listener({ view: 'inbox', id: 'from-a-link' })));
  await page.waitForFunction(() => document.querySelector('[data-item-id="from-a-link"].work-marked'), {
    timeout: 10000,
  });
  const state = await page.evaluate(() => ({
    focused: document.activeElement?.tagName,
    status: window.__inbox.find(entry => entry.id === 'from-a-link').status,
  }));
  assert.equal(state.focused, 'H1');
  assert.equal(state.status, 'unread');
  await page.close();
});
