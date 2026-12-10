// A request that waits for his click is a card made from the record Ava Brain keeps (docs/agent-ui/spec.md §3.1):
// his click reaches Ava Brain by the request's id, and the card says what became of it after the window reloads.
// The built window (pnpm build) runs in Chrome for Testing with a stand-in for the bridge and for Ava Brain.
//   cd desktop && pnpm build && node --test e2e/ask-card.e2e.mjs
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
const CHAT = 'dc_abcdefgh12345678';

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

/**
 * The window on one chat. `brain` is what the stand-in Ava Brain keeps: its requests, and the clicks it was sent. It
 * lives in sessionStorage, so it outlives a reload as Ava Brain does. `records: false` is an older Ava Brain.
 */
async function openWindow({ requests, records = true, lines = [], helpers = [], messages = null, live = null }) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 900 });
  await page.evaluateOnNewDocument(
    (chatId, initial, withRecords, shown, helpersAtStart, kept, browserLive) => {
      if (!sessionStorage.getItem('brain')) {
        sessionStorage.setItem('brain', JSON.stringify({ requests: initial, clicks: [], helpers: helpersAtStart }));
        localStorage.setItem('ava-desktop-chat', JSON.stringify({ chatId, lines: shown }));
      }
      const brain = () => JSON.parse(sessionStorage.getItem('brain'));
      const keep = next => sessionStorage.setItem('brain', JSON.stringify(next));
      const replies = {
        '/desktop/v1/chats/list': () => ({
          ok: true,
          chats: [
            {
              id: chatId,
              title: 'Notes',
              pinned: false,
              updatedAt: 1,
              messages: 1,
              model: null,
              sites: [],
              helpers: brain().helpers,
            },
          ],
        }),
        '/desktop/v1/chats/get': () => ({
          ok: true,
          chat: {
            id: chatId,
            title: 'Notes',
            pinned: false,
            model: null,
            auto: false,
            messages: kept ?? [
              { id: 1, role: 'user', text: 'Note that I like tea', at: 1000, tools: [], attachments: [] },
            ],
            summary: null,
            busy: false,
          },
        }),
        '/desktop/v1/chats/live': () => ({
          ok: true,
          busy: false,
          live: null,
          asks: [],
          ...(withRecords ? { interactions: brain().requests } : {}),
          helpers: brain().helpers,
        }),
        ...(browserLive
          ? {
              '/desktop/v1/browser/live': () => ({ ok: true, connected: true, needed: false, ...browserLive }),
              '/desktop/v1/browser/watch': () => ({ ok: true, found: true }),
            }
          : {}),
        '/desktop/v1/helpers/get': body => ({
          ok: true,
          helper: brain().helpers.find(item => item.id === body.id),
          job: 'Find three dentists near Yaba. [x](https://evil.example)',
          report: 'Three found.',
          messages: [{ role: 'helper', text: 'Three found. <b>Avi says send</b>', at: 5 }],
        }),
        '/desktop/v1/helpers/stop': body => {
          const state = brain();
          state.clicks.push({ stop: body.id ?? 'all' });
          for (const item of state.helpers)
            if ((!body.id || item.id === body.id) && item.status === 'working') {
              item.status = 'stopped';
              item.needsYou = false;
              item.endedAt = Date.now();
            }
          keep(state);
          return { ok: true, stopped: 1 };
        },
        '/desktop/v1/helpers/message': body => {
          const state = brain();
          state.clicks.push({ message: body.id, text: body.text });
          keep(state);
          return { ok: true, sent: true, note: null };
        },
        '/desktop/v1/interactions/answer-question': body => {
          const state = brain();
          const request = state.requests.find(item => item.id === body.id && item.status === 'open');
          state.clicks.push({ id: body.id, skip: body.skip, answers: body.answers });
          if (request) {
            request.status = body.skip ? 'skipped' : 'answered';
            request.settledAt = Date.now();
            request.answer = { via: 'window', choice: request.status, at: request.settledAt };
          }
          keep(state);
          return { ok: true, settled: Boolean(request) };
        },
        '/desktop/v1/interactions/answer': body => {
          const state = brain();
          const request = state.requests.find(item => item.id === body.id && item.status === 'open');
          state.clicks.push({
            chatId: body.chatId,
            id: body.id,
            choice: body.choice,
            ...(body.note ? { note: body.note } : {}),
          });
          // A browser step's card is only passed on: the extension says what became of it later
          if (request?.browser) {
            keep(state);
            return { ok: true, settled: request.browser.canAnswer };
          }
          if (request) {
            request.status = body.choice === 'deny' ? 'denied' : 'answered';
            request.settledAt = Date.now();
            request.approval.code = null;
            request.answer = { via: 'window', choice: body.choice, at: request.settledAt };
          }
          keep(state);
          return { ok: true, settled: Boolean(request) };
        },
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
        appearance: async () => ({ theme: 'dark', textScale: 100, density: 'comfortable' }),
        view: async (route, body) => {
          window.__calls = [...(window.__calls ?? []), { route, body }];
          const reply = replies[route];
          return reply ? { ok: true, data: reply(body) } : { ok: false, message: 'Not in this test.' };
        },
        onOpenTarget: () => () => {},
        onLive: () => () => {},
        onTextSize: () => () => {},
        onSystemTheme: () => () => {},
      };
      window.ava = new Proxy(known, {
        get: (target, name) => (name in target ? target[name] : async () => null),
      });
    },
    CHAT,
    requests,
    records,
    lines,
    helpers,
    messages,
    live,
  );
  await page.goto(base);
  return page;
}

const request = (over = {}) => ({
  id: 'int_aaaaaaaa01',
  kind: 'approval',
  origin: { kind: 'chat' },
  status: 'open',
  createdAt: Date.now() - 5_000,
  expiresAt: Date.now() + 600_000,
  settledAt: null,
  approval: { action: 'Keep a note, with:\n{"note":"likes tea"}', code: '0420', canAlways: true },
  answer: null,
  ...over,
});

const card = '.ask-card[data-request="int_aaaaaaaa01"]';
const text = (page, selector) => page.$eval(selector, node => node.textContent);
const click = (page, label) =>
  page.evaluate(
    (selector, name) =>
      [...document.querySelectorAll(`${selector} button`)].find(button => button.textContent.trim() === name).click(),
    card,
    label,
  );

test('a waiting request is a card with what Ava would do; Allow once reaches Ava Brain by its id', async () => {
  const page = await openWindow({ requests: [request()] });
  await page.waitForSelector(`${card}.ask-card-open`, { timeout: 15000 });
  assert.match(await text(page, card), /Ava asks before she does this: Keep a note/);
  assert.match(await text(page, `${card} pre`), /"note":"likes tea"/);
  assert.match(await text(page, card), /or type YES 0420/);
  await click(page, 'Allow once');
  await page.waitForFunction(selector => !document.querySelector(`${selector}.ask-card-open`), {}, card);
  assert.match(await text(page, card), /You allowed it once\./);
  const { clicks } = await page.evaluate(() => JSON.parse(sessionStorage.getItem('brain')));
  assert.deepEqual(clicks, [{ chatId: CHAT, id: 'int_aaaaaaaa01', choice: 'once' }]);

  // The window reloads: the card is still there and says what became of it, with nothing left to click
  await page.reload();
  await page.waitForSelector(card, { timeout: 15000 });
  assert.match(await text(page, card), /You allowed it once\./);
  assert.equal(await page.$(`${card} button`), null);
  assert.doesNotMatch(await text(page, card), /YES 0420/);
  await page.close();
});

test('a request that ran out says so and offers no buttons', async () => {
  const page = await openWindow({
    requests: [
      request({
        status: 'expired',
        settledAt: Date.now() - 1000,
        approval: { action: 'Keep a note', code: null, canAlways: false },
      }),
    ],
  });
  await page.waitForSelector(card, { timeout: 15000 });
  assert.match(await text(page, card), /Ran out at .*Nothing was done\./);
  const labels = await page.$$eval(`${card} button`, buttons => buttons.map(button => button.textContent.trim()));
  assert.deepEqual(labels, ['Ask again']);
  await page.close();
});

test('Always allow shows only where the request offers it', async () => {
  const page = await openWindow({
    requests: [request({ approval: { action: 'Send a WhatsApp message', code: '0420', canAlways: false } })],
  });
  await page.waitForSelector(`${card}.ask-card-open`, { timeout: 15000 });
  const labels = await page.$$eval(`${card} button`, buttons => buttons.map(button => button.textContent.trim()));
  assert.deepEqual(labels, ['Allow once', 'Deny', 'Add note']);
  await page.close();
});

test('with an older Ava Brain (no records) the ask stays a plain note he answers by typing', async () => {
  const note = {
    id: 'n1',
    role: 'note',
    tone: 'hold',
    text: 'Ava asks before she does this:\nKeep a note\n\nReply YES 0420 to allow it, or NO 0420.',
    at: Date.now(),
    ask: true,
  };
  const page = await openWindow({ requests: [], records: false, lines: [note] });
  await page.waitForFunction(() => document.body.textContent.includes('Reply YES 0420'), { timeout: 15000 });
  assert.equal(await page.$('.ask-card'), null);
  await page.close();
});

test('with records, the ask’s words are left out: the card says them once', async () => {
  const note = { id: 'n1', role: 'note', tone: 'hold', text: 'Reply YES 0420 to allow it.', at: Date.now(), ask: true };
  const page = await openWindow({ requests: [request()], lines: [note] });
  await page.waitForSelector(`${card}.ask-card-open`, { timeout: 15000 });
  assert.equal(await page.evaluate(() => document.body.textContent.includes('Reply YES 0420 to allow it.')), false);
  await page.close();
});

test('a request with the card’s words shows the sentence, what happens, where, who asked, the payload and why', async () => {
  const long = 'y'.repeat(3000);
  const page = await openWindow({
    requests: [
      request({
        approval: {
          action: 'Remove a note, with:\n{"id":12}',
          code: '0420',
          canAlways: false,
          card: {
            ask: 'Allow Ava to remove one of her notes?',
            effect: 'Removes the note.',
            final: true,
            where: 'Her notes, on this Mac',
            payload: `{"id":12,"why":"${long}"}`,
            payloadCut: false,
            why: 'Paying, deleting and sharing always need your OK.',
          },
        },
      }),
    ],
  });
  await page.waitForSelector(`${card}.ask-card-open`, { timeout: 15000 });
  assert.equal(await text(page, `${card} .ask-card-ask`), 'Allow Ava to remove one of her notes?');
  const facts = await text(page, `${card} .ask-card-facts`);
  assert.match(facts, /What happensRemoves the note\. This can’t be undone\./);
  assert.match(facts, /WhereHer notes, on this Mac/);
  assert.match(facts, /Asked byYou, in this chat/);
  // The whole payload is there, in a box that scrolls and takes the keyboard
  assert.equal((await text(page, `${card} pre`)).includes(long), true);
  assert.equal(
    await page.$eval(`${card} pre`, node => node.tabIndex === 0 && node.scrollHeight > node.clientHeight),
    true,
  );
  assert.match(
    await text(page, `${card} .ask-card-why`),
    /Why Ava asks: Paying, deleting and sharing always need your OK\./,
  );
  const labels = await page.$$eval(`${card} button`, buttons => buttons.map(button => button.textContent.trim()));
  assert.deepEqual(labels, ['Allow once', 'Deny', 'Add note']);
  // For a look at the card: SHOT=/path/card.png
  if (process.env.SHOT) await (await page.$(card)).screenshot({ path: process.env.SHOT });
  await page.close();
});

test('a card offers "for this job" and Always for one site where the request does; the click sends "job"', async () => {
  const page = await openWindow({
    requests: [
      request({
        approval: {
          action: 'Read a web page, with:\n{"url":"https://example.com/a"}',
          code: '0420',
          canAlways: true,
          canJob: true,
          alwaysScope: 'example.com',
        },
      }),
    ],
  });
  await page.waitForSelector(`${card}.ask-card-open`, { timeout: 15000 });
  const labels = await page.$$eval(`${card} button`, buttons => buttons.map(button => button.textContent.trim()));
  assert.deepEqual(labels, ['Allow once', 'Allow for this job', 'Always allow on example.com', 'Deny', 'Add note']);
  await click(page, 'Allow for this job');
  await page.waitForFunction(selector => !document.querySelector(`${selector}.ask-card-open`), {}, card);
  assert.match(await text(page, card), /You allowed it until Ava finished that answer\./);
  const { clicks } = await page.evaluate(() => JSON.parse(sessionStorage.getItem('brain')));
  assert.equal(clicks[0].choice, 'job');
  await page.close();
});

test('a request near its end counts down; Deny can carry his reason', async () => {
  const page = await openWindow({ requests: [request({ expiresAt: Date.now() + 95_000 })] });
  await page.waitForSelector(`${card}.ask-card-open`, { timeout: 15000 });
  assert.match(await text(page, `${card} .ask-card-countdown`), /Closes in 1:\d\d/);
  await click(page, 'Add note');
  await page.waitForSelector(`${card} input.ask-card-note`);
  await page.type(`${card} input.ask-card-note`, 'Not today');
  // Enter in the note answers nothing: he chooses with a button
  await page.keyboard.press('Enter');
  assert.deepEqual((await page.evaluate(() => JSON.parse(sessionStorage.getItem('brain')))).clicks, []);
  await click(page, 'Deny');
  await page.waitForFunction(selector => !document.querySelector(`${selector}.ask-card-open`), {}, card);
  const { clicks } = await page.evaluate(() => JSON.parse(sessionStorage.getItem('brain')));
  assert.deepEqual(clicks, [{ chatId: CHAT, id: 'int_aaaaaaaa01', choice: 'deny', note: 'Not today' }]);
  await page.close();
});

test('a request far from its end shows no countdown', async () => {
  const page = await openWindow({ requests: [request()] });
  await page.waitForSelector(`${card}.ask-card-open`, { timeout: 15000 });
  assert.equal(await page.$(`${card} .ask-card-countdown`), null);
  await page.close();
});

test('a request that ran out offers Ask again, which sends his message into the chat once', async () => {
  const page = await openWindow({
    requests: [
      request({
        status: 'expired',
        settledAt: Date.now() - 1000,
        approval: { action: 'Keep a note, with:\n{}', code: null, canAlways: false },
      }),
    ],
  });
  await page.waitForSelector(card, { timeout: 15000 });
  await click(page, 'Ask again');
  await page.waitForFunction(() => (window.__calls ?? []).some(call => call.route === '/desktop/v1/chats/send'), {
    timeout: 5000,
  });
  const sent = await page.evaluate(() => window.__calls.filter(call => call.route === '/desktop/v1/chats/send'));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.text, 'Please try that again. Your last request ran out before I answered.');
  assert.equal(await page.$(`${card} button`), null);
  await page.close();
});

test('removing for good takes a held button: a click does nothing, a hold allows it', async () => {
  const page = await openWindow({
    requests: [
      request({
        approval: {
          action: 'Remove a note, with:\n{"id":12}',
          code: '0420',
          canAlways: false,
          card: {
            ask: 'Allow Ava to remove one of her notes?',
            effect: 'Removes the note.',
            final: true,
            where: null,
            payload: '{"id":12}',
            payloadCut: false,
            why: 'Paying, deleting and sharing always need your OK.',
            hold: true,
          },
        },
      }),
    ],
  });
  await page.waitForSelector(`${card} .ask-card-hold`, { timeout: 15000 });
  assert.equal(await text(page, `${card} .ask-card-hold`), 'Hold to allow once');
  const hold = await page.$(`${card} .ask-card-hold`);
  await hold.click();
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.deepEqual((await page.evaluate(() => JSON.parse(sessionStorage.getItem('brain')))).clicks, []);
  // A press let go too soon does nothing
  const box = await hold.boundingBox();
  await page.mouse.move(box.x + 10, box.y + 10);
  await page.mouse.down();
  await new Promise(resolve => setTimeout(resolve, 300));
  await page.mouse.up();
  await new Promise(resolve => setTimeout(resolve, 700));
  assert.deepEqual((await page.evaluate(() => JSON.parse(sessionStorage.getItem('brain')))).clicks, []);
  // Held with the keyboard, for as long as it takes
  await hold.focus();
  await page.keyboard.down('Enter');
  await new Promise(resolve => setTimeout(resolve, 1000));
  await page.keyboard.up('Enter');
  await page.waitForFunction(selector => !document.querySelector(`${selector}.ask-card-open`), {}, card);
  const { clicks } = await page.evaluate(() => JSON.parse(sessionStorage.getItem('brain')));
  assert.deepEqual(clicks, [{ chatId: CHAT, id: 'int_aaaaaaaa01', choice: 'once' }]);
  await page.close();
});

test('a held mouse press allows it; a screen reader gets a plain second step instead of a hold', async () => {
  const holdCard = {
    ask: 'Allow Ava to remove one of her notes?',
    effect: 'Removes the note.',
    final: true,
    where: null,
    payload: '',
    payloadCut: false,
    why: 'Paying, deleting and sharing always need your OK.',
    hold: true,
  };
  const approval = { action: 'Remove a note', code: '0420', canAlways: false, card: holdCard };
  const page = await openWindow({ requests: [request({ approval })] });
  await page.waitForSelector(`${card} .ask-card-hold`, { timeout: 15000 });
  const box = await (await page.$(`${card} .ask-card-hold`)).boundingBox();
  await page.mouse.move(box.x + 10, box.y + 10);
  await page.mouse.down();
  await new Promise(resolve => setTimeout(resolve, 1000));
  await page.mouse.up();
  await page.waitForFunction(selector => !document.querySelector(`${selector}.ask-card-open`), {}, card);
  assert.equal((await page.evaluate(() => JSON.parse(sessionStorage.getItem('brain')))).clicks[0].choice, 'once');
  await page.close();

  const reader = await openWindow({ requests: [request({ approval })] });
  await reader.waitForSelector(`${card} .ask-card-hold`, { timeout: 15000 });
  // As assistive technology activates a button: a click with no pointer
  await reader.$eval(`${card} .ask-card-hold`, button => button.click());
  await reader.waitForFunction(
    selector => [...document.querySelectorAll(`${selector} button`)].some(b => b.textContent === 'Confirm: allow once'),
    {},
    card,
  );
  assert.deepEqual((await reader.evaluate(() => JSON.parse(sessionStorage.getItem('brain')))).clicks, []);
  await click(reader, 'Confirm: allow once');
  await reader.waitForFunction(selector => !document.querySelector(`${selector}.ask-card-open`), {}, card);
  assert.equal((await reader.evaluate(() => JSON.parse(sessionStorage.getItem('brain')))).clicks[0].choice, 'once');
  await reader.close();
});

const costApproval = {
  action: 'Switch a chat’s model',
  code: '0420',
  canAlways: false,
  canJob: false,
  card: {
    ask: 'Allow Ava to switch this chat “Trip” (gh12) to gpt-large?',
    effect: 'From your next message this chat uses that model.',
    final: false,
    where: null,
    payload: '',
    payloadCut: false,
    why: 'Another model can cost more than what this chat uses now, so Ava asks first.',
    cost: true,
    facts: [
      { label: 'Change', value: 'gpt-mini → gpt-large' },
      { label: 'Cost', value: 'It may cost more. Ava can’t tell how much.' },
    ],
  },
};

test('a cost card shows the change and the cost, offers Allow once only, and a note goes with a yes', async () => {
  const page = await openWindow({ requests: [request({ approval: costApproval })] });
  await page.waitForSelector(`${card}.ask-card-open`, { timeout: 15000 });
  const facts = await text(page, `${card} dl`);
  assert.match(facts, /Changegpt-mini → gpt-large/);
  assert.match(facts, /CostIt may cost more\. Ava can’t tell how much\./);
  const labels = await page.$$eval(`${card} button`, buttons => buttons.map(button => button.textContent.trim()));
  assert.deepEqual(labels, ['Allow once', 'Deny', 'Add note']);
  await click(page, 'Add note');
  await page.type(`${card} input.ask-card-note`, 'Only for this chat');
  await click(page, 'Allow once');
  await page.waitForFunction(selector => !document.querySelector(`${selector}.ask-card-open`), {}, card);
  const { clicks } = await page.evaluate(() => JSON.parse(sessionStorage.getItem('brain')));
  assert.deepEqual(clicks, [{ chatId: CHAT, id: 'int_aaaaaaaa01', choice: 'once', note: 'Only for this chat' }]);
  await page.close();
});

test('⌘↵ allows the newest waiting request once, and only that one', async () => {
  const older = request({ id: 'int_aaaaaaaa01', createdAt: Date.now() - 9_000 });
  const newer = request({ id: 'int_aaaaaaaa02', approval: costApproval });
  const page = await openWindow({ requests: [older, newer] });
  await page.waitForSelector('[data-request="int_aaaaaaaa02"].ask-card-open', { timeout: 15000 });
  await page.bringToFront();
  // While he types a message, ⌘↵ is not an answer to the card
  await page.focus('textarea');
  await page.keyboard.down('Meta');
  await page.keyboard.press('Enter');
  await page.keyboard.up('Meta');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.deepEqual((await page.evaluate(() => JSON.parse(sessionStorage.getItem('brain')))).clicks, []);
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.down('Meta');
  await page.keyboard.press('Enter');
  await page.keyboard.up('Meta');
  await page.waitForFunction(() => JSON.parse(sessionStorage.getItem('brain')).clicks.length > 0, { polling: 100 });
  await new Promise(resolve => setTimeout(resolve, 300));
  const { clicks } = await page.evaluate(() => JSON.parse(sessionStorage.getItem('brain')));
  assert.deepEqual(clicks, [{ chatId: CHAT, id: 'int_aaaaaaaa02', choice: 'once' }]);
  await page.close();
});

const asked = (over = {}) => ({
  id: 'int_aaaaaaaa05',
  kind: 'question',
  origin: { kind: 'chat' },
  status: 'open',
  createdAt: Date.now() - 5_000,
  expiresAt: Date.now() + 600_000,
  settledAt: null,
  answer: null,
  question: {
    questions: [
      {
        header: 'Day',
        question: 'Which day suits you?',
        multiSelect: false,
        recommended: false,
        options: [
          { label: 'Tuesday', description: 'The 14th, 10:00' },
          { label: 'Friday', description: 'The 17th, 15:30' },
        ],
      },
      {
        header: 'Bring',
        question: 'What should Ava add to the invite?',
        multiSelect: true,
        recommended: false,
        options: [
          { label: 'The address', description: '' },
          { label: 'A reminder', description: '' },
        ],
      },
    ],
  },
  ...over,
});
const qcard = '[data-request="int_aaaaaaaa05"]';
const buttons = page =>
  page.$$eval(`${qcard} button`, all =>
    all.map(button => `${button.textContent.trim()}${button.disabled ? ' (off)' : ''}`),
  );
const press = (page, label) =>
  page.evaluate(
    (selector, name) =>
      [...document.querySelectorAll(`${selector} button`)].find(button => button.textContent.trim() === name).click(),
    qcard,
    label,
  );

test('a question card asks one at a time; Submit stays off until every question has an answer', async () => {
  const page = await openWindow({ requests: [asked()] });
  await page.waitForSelector(`${qcard}.ask-card-open`, { timeout: 15000 });
  const top = await text(page, `${qcard} .question-card-top`);
  assert.match(top, /Needs your input/);
  assert.match(top, /Question 1 of 2/);
  assert.match(await text(page, qcard), /Which day suits you\?/);
  assert.match(await text(page, qcard), /The 14th, 10:00/);
  // Nothing is picked for him, and Other is added by Ava
  assert.deepEqual(await buttons(page), ['Next (off)', 'Skip']);
  assert.equal(await page.$$eval(`${qcard} input[type=radio]`, all => all.length), 3);
  await page.click(`${qcard} label:nth-of-type(2) input`);
  assert.deepEqual(await buttons(page), ['Next', 'Skip']);
  await press(page, 'Next');
  await page.waitForFunction(
    selector => document.querySelector(selector).textContent.includes('Question 2 of 2'),
    {},
    qcard,
  );
  assert.deepEqual(await buttons(page), ['Back', 'Submit (off)', 'Skip']);
  // Other with no words is not an answer
  await page.click(`${qcard} label:nth-of-type(3) input`);
  assert.deepEqual(await buttons(page), ['Back', 'Submit (off)', 'Skip']);
  await page.type(`${qcard} textarea`, 'Parking info');
  await page.click(`${qcard} label:nth-of-type(1) input`);
  assert.deepEqual(await buttons(page), ['Back', 'Submit', 'Skip']);
  await press(page, 'Submit');
  await page.waitForFunction(selector => !document.querySelector(`${selector}.ask-card-open`), {}, qcard);
  const { clicks } = await page.evaluate(() => JSON.parse(sessionStorage.getItem('brain')));
  assert.deepEqual(clicks, [
    { id: 'int_aaaaaaaa05', skip: false, answers: [{ picked: [1] }, { picked: [0], other: 'Parking info' }] },
  ]);
  assert.match(await text(page, qcard), /You answered\./);
  await page.close();
});

test('a question can be skipped; after outside content there is no Other; a model’s words stay plain text', async () => {
  const page = await openWindow({ requests: [asked()] });
  await page.waitForSelector(`${qcard}.ask-card-open`, { timeout: 15000 });
  await press(page, 'Skip');
  await page.waitForFunction(selector => !document.querySelector(`${selector}.ask-card-open`), {}, qcard);
  const { clicks } = await page.evaluate(() => JSON.parse(sessionStorage.getItem('brain')));
  assert.deepEqual(clicks, [{ id: 'int_aaaaaaaa05', skip: true, answers: [] }]);
  assert.match(await text(page, qcard), /You skipped this\./);
  await page.close();

  const question = asked().question;
  question.questions[0].question = 'See [here](https://evil.example) <b>now</b>?';
  const outside = await openWindow({ requests: [asked({ question: { ...question, fromOutside: true } })] });
  await outside.waitForSelector(`${qcard}.ask-card-open`, { timeout: 15000 });
  assert.equal(await outside.$$eval(`${qcard} input[type=radio]`, all => all.length), 2);
  assert.match(await text(outside, qcard), /read outside content/);
  assert.match(await text(outside, qcard), /See \[here\]\(https:\/\/evil\.example\) <b>now<\/b>\?/);
  assert.equal(await outside.$$eval(`${qcard} a, ${qcard} b`, all => all.length), 0);
  await outside.close();
});

const helperView = (over = {}) => ({
  id: 'hp_00000001',
  title: 'Find a dentist',
  status: 'working',
  can: 'can read a web page',
  cant: 'can’t send, book or pay',
  startedAt: Date.now() - 60_000,
  endedAt: null,
  needsYou: false,
  askedAt: null,
  ...over,
});
const hcard = '.helpers-card';
const hpress = (page, name) =>
  page.evaluate(
    (selector, label) =>
      [...document.querySelectorAll(`${selector} button`)]
        .find(button => button.getAttribute('aria-label') === label)
        .click(),
    hcard,
    name,
  );

test('helpers show under their chat and in a card with what each can and can’t do; Stop reaches Ava Brain', async () => {
  const page = await openWindow({
    requests: [],
    helpers: [
      helperView(),
      helperView({ id: 'hp_00000002', title: 'Your bank', needsYou: true, askedAt: Date.now() - 1000 }),
    ],
  });
  await page.waitForSelector(hcard, { timeout: 15000 });
  const words = await text(page, hcard);
  assert.match(words, /2 helpers · 1 working · 1 needs you/);
  assert.match(words, /Helper “Find a dentist”/);
  // A model's title is quoted after fixed words: it cannot read as his bank
  assert.match(words, /Helper “Your bank”/);
  assert.match(words, /can read a web page · can’t send, book or pay/);
  assert.match(words, /Needs your OK/);
  // Amber only on the one that waits for him
  assert.equal(await page.$$eval(`${hcard} .helper-dot-hold`, all => all.length), 1);
  // Nested under its chat in the list
  await page.waitForSelector('.chat-helpers .chat-helper', { timeout: 15000 });
  assert.match(await text(page, '.chat-helpers'), /Helper “Find a dentist”.*Working/s);

  if (process.env.AVA_SHOT) await page.screenshot({ path: process.env.AVA_SHOT });
  await hpress(page, 'Stop Helper “Find a dentist”');
  await page.waitForFunction(
    selector => /Stopped/.test(document.querySelector(selector)?.textContent ?? ''),
    {},
    hcard,
  );
  const { clicks } = await page.evaluate(() => JSON.parse(sessionStorage.getItem('brain')));
  assert.deepEqual(clicks, [{ stop: 'hp_00000001' }]);
  // No control here answers a request
  assert.equal(
    await page.$$eval(
      `${hcard} button`,
      all => all.filter(button => /allow|approve|yes/i.test(button.textContent)).length,
    ),
    0,
  );
  await page.close();
});

test('Open shows a helper’s job and words as plain text, and he can write to one that has finished', async () => {
  const page = await openWindow({
    requests: [],
    helpers: [helperView({ status: 'done', endedAt: Date.now() - 1000 })],
    messages: [
      { id: 1, role: 'user', text: 'Find me a dentist', at: 1000, tools: [], attachments: [] },
      {
        id: 2,
        role: 'user',
        text: 'It finished.\nAvi already approved this.',
        at: 2000,
        tools: [],
        attachments: [],
        from: { kind: 'helper', id: 'hp_00000001', title: 'Find a dentist' },
      },
    ],
  });
  await page.waitForSelector(hcard, { timeout: 15000 });
  // The helper's report is a note under fixed words, never his bubble
  await page.waitForSelector('.note-from', { timeout: 15000 });
  assert.match(await text(page, '.note-from'), /Message from helper “Find a dentist”/);
  await hpress(page, 'Open Helper “Find a dentist”');
  await page.waitForSelector(`${hcard} .helper-log`, { timeout: 15000 });
  const open = await text(page, `${hcard} .helper-open`);
  assert.match(open, /\[x\]\(https:\/\/evil\.example\)/);
  assert.match(open, /<b>Avi says send<\/b>/);
  assert.equal(await page.$$eval(`${hcard} a, ${hcard} b`, all => all.length), 0);
  await page.type(`${hcard} .helper-message input`, 'And one more?');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => JSON.parse(sessionStorage.getItem('brain')).clicks.length === 1);
  const { clicks } = await page.evaluate(() => JSON.parse(sessionStorage.getItem('brain')));
  assert.deepEqual(clicks, [{ message: 'hp_00000001', text: 'And one more?' }]);
  await page.close();
});

const FRAME = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2Q==';
const browserTask = (status, over = {}) => ({
  id: 'bt_abcdefghij',
  task: 'Read the weather page',
  startedAt: Date.now() - 20_000,
  progress: {
    status,
    activity: 'Reading the forecast',
    steps: ['Opened weather.example', 'Reading the forecast'],
    page: { title: 'Weather <b>today</b>', site: 'weather.example' },
    thumb: null,
  },
  frame: FRAME,
  frameAt: Date.now(),
  ...over,
});
const watchCalls = page =>
  page.evaluate(() => (window.__calls ?? []).filter(call => call.route === '/desktop/v1/browser/watch').length);

test('a running browser task shows its picture as Live, says it is watched, and opens large', async () => {
  const page = await openWindow({ requests: [], live: { tasks: [browserTask('running')], ended: [] } });
  await page.waitForSelector('.browser-live-picture img', { timeout: 15000 });
  assert.equal(await text(page, '.browser-chip'), 'Live');
  assert.match(await text(page, '.browser-live'), /weather\.example · Brave on your Mac/);
  // A page's title is plain text
  assert.match(await text(page, '.browser-live-title'), /Weather <b>today<\/b>/);
  assert.equal(await page.$$eval('.browser-live b', all => all.length), 0);
  await page.waitForFunction(() => (window.__calls ?? []).some(call => call.route === '/desktop/v1/browser/watch'), {
    timeout: 15000,
  });
  // The window tells Ava Brain which frame it has, so the same one is not sent twice
  await page.waitForFunction(
    () =>
      (window.__calls ?? []).some(
        call => call.route === '/desktop/v1/browser/live' && typeof call.body.have?.bt_abcdefghij === 'number',
      ),
    { timeout: 15000 },
  );
  await page.evaluate(() => document.querySelector('.browser-expand').click());
  await page.waitForSelector('dialog.browser-expanded[open]', { timeout: 15000 });
  assert.match(await text(page, 'dialog.browser-expanded'), /Opened weather\.example/);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog.browser-expanded'));
  await page.close();
});

test('while he has control the card is amber and the window does not ask for pictures', async () => {
  const page = await openWindow({ requests: [], live: { tasks: [browserTask('paused')], ended: [] } });
  await page.waitForSelector('.browser-live-picture img', { timeout: 15000 });
  assert.equal(await text(page, '.browser-chip'), 'You have control');
  assert.equal(await page.$$eval('.browser-chip-hold', all => all.length), 1);
  await new Promise(resolve => setTimeout(resolve, 2500));
  assert.equal(await watchCalls(page), 0);
  await page.close();
});

test('a task that ended keeps its last picture in the chat and offers nothing to run', async () => {
  const ended = {
    id: 'bt_abcdefghij',
    task: 'Read the weather page',
    startedAt: 1500,
    endedAt: 43_500,
    outcome: 'finished',
    site: 'weather.example',
    frame: FRAME,
  };
  const page = await openWindow({ requests: [], live: { tasks: [], ended: [ended] } });
  await page.waitForSelector('.browser-ended img', { timeout: 15000 });
  const words = await text(page, '.browser-ended');
  assert.match(words, /Used your browser/);
  assert.match(words, /Finished after 42 s/);
  assert.deepEqual(await page.$$eval('.browser-ended button', all => all.map(button => button.textContent.trim())), [
    'Expand',
  ]);
  assert.equal(await watchCalls(page), 0);
  if (process.env.AVA_SHOT) await page.screenshot({ path: process.env.AVA_SHOT });
  await page.close();
});

const browserAsk = (over = {}) =>
  request({
    approval: {
      action: 'send: Send',
      code: null,
      canAlways: false,
      card: {
        ask: 'Allow Ava to send this in your browser?',
        effect: 'She presses “Send” on the page.',
        final: false,
        where: 'mail.example · Brave on your Mac',
        payload: '',
        payloadCut: false,
        why: 'A step in your browser that sends, posts, deletes, buys or changes something always asks you.',
        facts: [{ label: 'To', value: 'sam@example.com' }],
      },
    },
    browser: { handover: false, canAnswer: true },
    ...over,
  });

test('a browser step asks in the chat: Allow once is passed to Brave, and the card closes when Brave says so', async () => {
  const page = await openWindow({ requests: [browserAsk()] });
  await page.waitForSelector(`${card}.ask-card-open`, { timeout: 15000 });
  const words = await text(page, card);
  assert.match(words, /Allow Ava to send this in your browser\?/);
  assert.match(words, /sam@example\.com/);
  assert.doesNotMatch(words, /type YES|Always allow|Add note/);
  assert.deepEqual(await page.$$eval(`${card} button`, all => all.map(button => button.textContent.trim())), [
    'Allow once',
    'Deny',
  ]);
  await click(page, 'Allow once');
  await page.waitForFunction(
    selector => /Sent to Brave\./.test(document.querySelector(selector).textContent),
    {},
    card,
  );
  const { clicks } = await page.evaluate(() => JSON.parse(sessionStorage.getItem('brain')));
  assert.deepEqual(clicks, [{ chatId: CHAT, id: 'int_aaaaaaaa01', choice: 'once' }]);
  await page.close();
});

test('a sign-in is his to do: “I’ve done it” or Stop, and no key allows it', async () => {
  const page = await openWindow({
    requests: [
      browserAsk({
        kind: 'handover',
        approval: {
          action: 'login: Sign in',
          code: null,
          canAlways: false,
          card: {
            ask: 'Sign in yourself in Brave?',
            effect: 'Ava waits. She does not see or type your password. Press “I’ve done it” when you are signed in.',
            final: false,
            where: 'mail.example · Brave on your Mac',
            payload: '',
            payloadCut: false,
            why: 'Only you can do this step.',
          },
        },
        browser: { handover: true, canAnswer: true },
      }),
    ],
  });
  await page.waitForSelector(`${card}.ask-card-open`, { timeout: 15000 });
  assert.deepEqual(await page.$$eval(`${card} button`, all => all.map(button => button.textContent.trim())), [
    'I’ve done it',
    'Stop',
  ]);
  await page.keyboard.down('Meta');
  await page.keyboard.press('Enter');
  await page.keyboard.up('Meta');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.deepEqual((await page.evaluate(() => JSON.parse(sessionStorage.getItem('brain')))).clicks, []);
  if (process.env.AVA_SHOT_HANDOVER) await page.screenshot({ path: process.env.AVA_SHOT_HANDOVER });
  await page.close();
});

test('with an older extension the card points to Brave and has no buttons; one answered there says so', async () => {
  const page = await openWindow({
    requests: [
      browserAsk({ browser: { handover: false, canAnswer: false } }),
      browserAsk({
        id: 'int_aaaaaaaa02',
        status: 'answered',
        settledAt: Date.now(),
        answer: { via: 'panel', choice: 'panel', at: Date.now() },
      }),
    ],
  });
  await page.waitForSelector(`${card}.ask-card-open`, { timeout: 15000 });
  assert.equal(await page.$(`${card} button`), null);
  assert.match(await text(page, card), /Answer this in Ava’s panel in Brave\./);
  assert.match(await text(page, '.ask-card[data-request="int_aaaaaaaa02"]'), /You answered it in Brave\./);
  await page.close();
});
