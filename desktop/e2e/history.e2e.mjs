// Nothing he does with Ava is lost (#434), in the built window: a hands-free conversation is kept in the chat as text
// and marked as said aloud, talking and a running answer carry on while he looks at another page (a pill says so and
// takes him back), and Today and the Inbox show what Ava did and what she needs. The built window (pnpm build) runs in
// Chrome for Testing with a stand-in for the bridge (the live voice's events included) and for Ava Brain. Fake words
// only. The same routes against a real Ava Brain are covered by companion/src/__tests__/activity.test.ts.
//   cd desktop && pnpm build && node --test e2e/history.e2e.mjs
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { findChrome } from '../../e2e/harness.mjs';

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'renderer');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const CHAT = 'dc_hist00000001';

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
  browser = await puppeteer.launch({
    executablePath: findChrome(),
    headless: true,
    // A made-up microphone: the live voice's words come from the stand-in bridge, never from sound
    args: ['--no-first-run', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  });
});

after(async () => {
  await browser?.close();
  server?.close();
});

/** The window, with a stand-in Ava Brain that keeps messages as the real one does (sessionStorage). */
async function openWindow({ today = null, inbox = [] } = {}) {
  const page = await browser.newPage();
  // Roomy (chat/layout.ts): the chat list sits beside the thread
  await page.setViewport({ width: 1500, height: 900 });
  await page.evaluateOnNewDocument(
    (chatId, todayDone, inboxItems) => {
      if (!sessionStorage.getItem('brain')) {
        sessionStorage.setItem('brain', JSON.stringify({ messages: [], busy: false, replies: [], seq: 0, next: 1 }));
        localStorage.setItem('ava-desktop-chat', JSON.stringify({ chatId, lines: [] }));
      }
      const brain = () => JSON.parse(sessionStorage.getItem('brain'));
      const keep = next => sessionStorage.setItem('brain', JSON.stringify(next));
      const add = (state, role, text, via) => {
        state.messages.push({
          id: state.next++,
          role,
          text,
          at: Date.now(),
          tools: [],
          attachments: [],
          ...(via ? { via } : {}),
        });
      };
      // The test's hand on Ava Brain: her answer to the turn that is running
      window.__finish = text => {
        const state = brain();
        add(state, 'assistant', text);
        state.busy = false;
        state.seq += 1;
        state.replies.push({ seq: state.seq, chatId, kind: 'answer', text, at: Date.now() });
        keep(state);
      };
      const hours = Array.from({ length: 24 }, () => ({ asks: 0, steps: 0, call: false }));
      const replies = {
        '/desktop/v1/chats/list': () => {
          const state = brain();
          if (!state.messages.length) return { ok: true, chats: [] };
          return {
            ok: true,
            chats: [
              {
                id: chatId,
                title: state.messages.find(m => m.role === 'user')?.text ?? 'New chat',
                pinned: false,
                updatedAt: Date.now(),
                messages: state.messages.length,
                model: null,
                sites: [],
                ...(state.messages.some(m => m.via === 'voice') ? { voice: true } : {}),
              },
            ],
          };
        },
        '/desktop/v1/chats/get': () => ({
          ok: true,
          chat: {
            id: chatId,
            title: 'Chat',
            pinned: false,
            model: null,
            auto: false,
            messages: brain().messages,
            summary: null,
            busy: brain().busy,
          },
        }),
        '/desktop/v1/chats/live': () => {
          const state = brain();
          window.__liveReads = (window.__liveReads ?? 0) + 1;
          return {
            ok: true,
            busy: state.busy,
            live: state.busy
              ? {
                  version: 1,
                  startedAt: Date.now(),
                  phase: 'answering',
                  parts: [{ kind: 'text', text: 'Looking at your week' }],
                  retry: null,
                }
              : null,
            asks: [],
            interactions: [],
            helpers: [],
          };
        },
        '/desktop/v1/chats/send': body => {
          const state = brain();
          add(state, 'user', body.text, body.voice ? 'voice' : undefined);
          state.busy = true;
          state.seq += 1;
          state.replies.push({ seq: state.seq, chatId, kind: 'working', text: '', at: Date.now() });
          keep(state);
          return { ok: true, browserOpen: false };
        },
        '/desktop/v1/chats/voice': body => {
          const state = brain();
          for (const line of body.lines) add(state, line.role, line.text, 'voice');
          keep(state);
          window.__voiceCalls = [...(window.__voiceCalls ?? []), body.lines];
          return { ok: true, kept: body.lines.length };
        },
        '/desktop/v1/today': () => ({
          ok: true,
          hours,
          asks: { app: 1, whatsapp: 0 },
          answers: 1,
          steps: 1,
          tools: [],
          runs: { done: 0, failed: 0, other: 0 },
          calls: 0,
          callMinutes: 0,
          waiting: { approvals: 0, tasks: 0 },
          model: null,
          done: todayDone ?? [],
        }),
        '/desktop/v1/inbox/list': () => ({
          ok: true,
          importedAt: 1,
          live: true,
          items: inboxItems,
          unread: inboxItems.filter(item => item.status === 'unread').length,
          approvals: 0,
        }),
        '/desktop/v1/tasks/list': () => ({ ok: true, importedAt: 1, live: true, tasks: [] }),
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
        startSeq: async () => 0,
        replies: async after => {
          const state = brain();
          return { replies: state.replies.filter(reply => reply.seq > after), restarted: false };
        },
        systemDark: async () => false,
        appearance: async () => ({ theme: 'dark', textScale: 100, density: 'comfortable' }),
        view: async (route, body) => {
          const reply = replies[route];
          return reply ? { ok: true, data: reply(body) } : { ok: false, message: 'Not in this test.' };
        },
        // The live voice (Gemini Live in the main process): the test speaks for it through window.__live
        liveStart: async () => ({ ok: true }),
        liveStop: async () => {
          window.__liveStopped = (window.__liveStopped ?? 0) + 1;
        },
        liveAudio: () => {},
        liveToolResult: () => {},
        onLive: listener => {
          window.__live = listener;
          return () => {
            if (window.__live === listener) window.__live = null;
          };
        },
        onOpenTarget: () => () => {},
        onTextSize: () => () => {},
        onSystemTheme: () => () => {},
      };
      window.ava = new Proxy(known, {
        get: (target, name) => (name in target ? target[name] : async () => null),
      });
    },
    CHAT,
    today,
    inbox,
  );
  await page.goto(base);
  return page;
}

const go = (page, title) =>
  page.evaluate(name => {
    const label = [...document.querySelectorAll('.rail .rail-label')].find(node => node.textContent.trim() === name);
    if (!label) throw new Error(`No ${name} in the rail`);
    label.closest('button').click();
  }, title);
const until = (page, check, arg) => page.waitForFunction(check, { timeout: 15000, polling: 200 }, arg);
const say = (page, event) => page.evaluate(e => window.__live(e), event);

test('a hands-free conversation is kept in the chat as said aloud, and carries on while he looks at Tasks', async () => {
  const page = await openWindow();
  await go(page, 'Chat');
  await until(page, () =>
    [...document.querySelectorAll('button')].some(button => button.textContent.trim() === 'Hands-free'),
  );
  await page.evaluate(() =>
    [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Hands-free').click(),
  );
  await until(page, () => typeof window.__live === 'function');
  await until(page, () => document.querySelector('.talk-note')?.dataset.phase === 'listening');

  // He asks, she answers aloud: Gemini writes both down in pieces
  await say(page, { type: 'heard', text: 'What should I pack' });
  await say(page, { type: 'heard', text: ' for Lisbon?' });
  await say(page, { type: 'said', text: 'A light jacket' });
  await say(page, { type: 'said', text: ' and walking shoes.' });
  await say(page, { type: 'turn' });
  await until(page, () => document.querySelectorAll('.said-aloud').length === 2);
  const shown = await page.$eval('main.chat', node => node.textContent);
  assert.match(shown, /What should I pack for Lisbon\?/);
  assert.match(shown, /A light jacket and walking shoes\./);
  assert.deepEqual(await page.evaluate(() => window.__voiceCalls), [
    [
      { role: 'user', text: 'What should I pack for Lisbon?' },
      { role: 'assistant', text: 'A light jacket and walking shoes.' },
    ],
  ]);
  // In his chat list, marked as talked aloud
  await until(page, () => Boolean(document.querySelector('.chat-voice')));

  // He looks at Tasks: the conversation goes on, and the pill says so
  await go(page, 'Tasks');
  await until(page, () => document.querySelector('[data-testid="working-pill"]')?.textContent.includes('Talking'));
  assert.equal(await page.evaluate(() => window.__liveStopped ?? 0), 0, 'Leaving the chat must not stop talking');
  await say(page, { type: 'heard', text: 'And an umbrella?' });
  await say(page, { type: 'said', text: 'Yes, rain is likely on Friday.' });
  await say(page, { type: 'turn' });
  await until(page, () => (window.__voiceCalls ?? []).length === 2);

  // Back through the pill: everything said is there
  await page.click('[data-testid="working-pill"]');
  await until(page, () => document.querySelectorAll('.said-aloud').length === 4);
  assert.match(await page.$eval('main.chat', node => node.textContent), /rain is likely on Friday/);
  await page.close();
});

test('an answer still being written goes on while he is on another page, and is there when he comes back', async () => {
  const page = await openWindow();
  await go(page, 'Chat');
  await page.waitForSelector('textarea[aria-label="Message Ava"]', { timeout: 15000 });
  await page.type('textarea[aria-label="Message Ava"]', 'How is my week looking?');
  await page.keyboard.press('Enter');
  await until(page, () => /How is my week looking\?/.test(document.querySelector('main.chat')?.textContent ?? ''));

  // Mid-answer he opens Tasks: the pill shows Ava is still working, and the stream is still read
  await go(page, 'Tasks');
  await until(page, () =>
    document.querySelector('[data-testid="working-pill"]')?.textContent.includes('Ava is working'),
  );
  const reads = await page.evaluate(() => window.__liveReads ?? 0);
  await until(page, before => (window.__liveReads ?? 0) > before + 2, reads);
  await page.evaluate(() => window.__finish('Your week is clear after Thursday.'));
  // The turn ended while he was away: the pill goes
  await until(page, () => !document.querySelector('[data-testid="working-pill"]'));

  await go(page, 'Chat');
  await until(page, () => /Your week is clear after Thursday\./.test(document.querySelector('main.chat').textContent));
  const answers = await page.$$eval(
    '.msg-ava',
    nodes => nodes.filter(node => node.textContent.includes('Your week is clear')).length,
  );
  assert.equal(answers, 1, 'The answer shows once');
  await page.close();
});

test('Today lists what Ava did, and the Inbox says what she needs and opens the chat it came from', async () => {
  const page = await openWindow({
    today: [
      { title: 'Find my invoice template', at: Date.now() - 60_000, status: 'done', chatId: CHAT },
      { title: 'Open an issue about the login bug', at: Date.now() - 30_000, status: 'open', chatId: CHAT },
    ],
    inbox: [
      {
        id: 'ava-need-1',
        title: 'Ava needs GitHub connected',
        body: 'From the chat, when you asked: “Open an issue about the login bug”',
        kind: 'need',
        from: 'Ava',
        status: 'unread',
        priority: 'normal',
        date: null,
        updatedAt: Date.now(),
        pending: false,
        chatId: CHAT,
      },
    ],
  });
  // Today opens from Home
  await go(page, 'Home');
  await until(page, () =>
    [...document.querySelectorAll('button')].some(button => button.textContent.trim() === 'Open Today'),
  );
  await page.evaluate(() =>
    [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Open Today').click(),
  );
  await until(page, () => Boolean(document.querySelector('.today-done')));
  const did = await page.$eval('.today-done', node => node.textContent);
  assert.match(did, /Done.*Find my invoice template/);
  assert.match(did, /Not finished.*Open an issue about the login bug/);

  await go(page, 'Inbox');
  await until(page, () => /Ava needs GitHub connected/.test(document.querySelector('.work-list')?.textContent ?? ''));
  assert.match(await page.$eval('.work-list', node => node.textContent), /Needs you/);
  await page.evaluate(() => document.querySelector('.work-list button').click());
  await until(page, () =>
    [...document.querySelectorAll('.work-detail button')].some(button => button.textContent.trim() === 'Open the chat'),
  );
  await page.evaluate(() =>
    [...document.querySelectorAll('.work-detail button')].find(b => b.textContent.trim() === 'Open the chat').click(),
  );
  await until(page, () => !document.querySelector('.chat-wrap')?.hidden);
  await page.close();
});
