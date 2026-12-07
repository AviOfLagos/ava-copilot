import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startMockLlm } from './mock-llm.mjs';
import { launchExtension, sleep } from './harness.mjs';

/**
 * "Is this still true?" (issue #269): two facts that disagree show as one card in Settings › Memory, and one click
 * keeps the newer one. Made-up facts only.
 */

let mock;
let extension;

before(async () => {
  mock = await startMockLlm({});
  extension = await launchExtension(mock);
});

after(async () => {
  await extension?.close();
  await mock?.close();
});

const DAY = 86_400_000;
const fact = (id, text, ageDays) => ({
  id,
  text,
  category: 'other',
  workspaceId: null,
  source: 'said',
  status: 'active',
  via: 'chat',
  createdAt: Date.now() - ageDays * DAY,
  updatedAt: Date.now() - ageDays * DAY,
  previous: [],
});

async function waitFor(check, what, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

test('two facts that disagree become one card, and one click keeps the newer', async () => {
  await extension.setStorage({
    'about-you': {
      facts: [
        fact('fact-old', 'Banks with Harbor Mutual', 40),
        fact('fact-new', 'Banks with Crestline Bank', 2),
        fact('fact-other', 'Prefers short answers', 10),
      ],
      goals: [],
      insights: [],
      lastReflectionAt: null,
    },
  });
  const page = await extension.openSettings('#memory', { width: 760, height: 900 });
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.waitForSelector('[aria-label="Is this still true?"]', { timeout: 15000 });
  const text = await page.evaluate(() => document.querySelector('[aria-label="Is this still true?"]').innerText);
  assert.match(text, /These two disagree/);
  assert.match(text, /Harbor Mutual/);
  assert.match(text, /Crestline Bank/);
  assert.doesNotMatch(text, /Prefers short answers/);

  await extension.clickOn(page, 'The newer one');
  await waitFor(
    async () => !(await extension.getStorage('about-you')).facts.some(one => one.id === 'fact-old'),
    'the older fact to go',
  );
  const facts = (await extension.getStorage('about-you')).facts.map(one => one.id).sort();
  assert.deepEqual(facts, ['fact-new', 'fact-other']);
  await page.waitForFunction(() => /Nothing to check right now/.test(document.body.innerText), {
    polling: 300,
    timeout: 10000,
  });
  assert.deepEqual(errors, []);
  await page.close();
});
