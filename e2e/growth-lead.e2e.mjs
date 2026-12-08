/**
 * The Growth Lead (docs/growth-team.md, Part 8), in a real browser profile: the team setup shows a "Growth team"
 * group, a growth agent needs a workspace with a product, and a sorted bug becomes a "[P0]" issue waiting in the
 * Inbox while a summary that holds a customer's email is sent back by code. Nothing is filed.
 *
 * Run: pnpm build && node --test e2e/growth-lead.e2e.mjs
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { heldNotifications, launchExtension, openSession, readThreads, sleep } from './harness.mjs';
import { startMockLlm } from './mock-llm.mjs';

const done = () => [{ done: { text: 'Scripted steps complete.', success: true } }];
const sort = fields => ({ sort_feedback: { intent: 'Sorting feedback', ...fields } });

const scenarios = {
  'sort-feedback': [
    () => [
      sort({
        feedback_id: 'fb-1',
        sort: 'bug',
        title: 'Magic link sign-in never arrives',
        summary: 'A customer cannot sign in: the magic link email never arrives.',
        cannot_sign_in: true,
      }),
    ],
    () => [
      sort({
        feedback_id: 'fb-2',
        sort: 'bug',
        title: 'Checkout fails',
        summary: 'ada@acme.test says the checkout page fails.',
        main_flow_broken: true,
      }),
    ],
    () => [sort({ feedback_id: 'fb-1', sort: 'bug', title: 'Again', summary: 'Sorted twice.', cannot_sign_in: true })],
    done,
  ],
  outreach: [
    () => [{ stop_contact: { intent: 'Stopping', email: 'bob@acme.test', why: 'unsubscribed' } }],
    () => [
      {
        draft_outreach: {
          intent: 'Drafting',
          email: 'bob@acme.test',
          source: 'https://github.com/acme/rockets',
          why: 'You build rocket kits.',
          subject: 'Rocket kits',
          body: 'A note about rocket kits.',
        },
      },
    ],
    () => [
      {
        draft_outreach: {
          intent: 'Drafting',
          email: 'ada@acme.test',
          source: 'https://github.com/acme/launchpad',
          why: 'You maintain an open-source launch checklist.',
          subject: 'Your launch checklist',
          body: 'Rocket Shop sells kits for model rockets. Would a kit for your checklist demo help?',
        },
      },
    ],
    done,
  ],
};

let mock;
let extension;
let session;

// E2E_SNAPS=<folder>: saves the panel at each step, for the short recording of the feature
let snapCount = 0;
async function snap(name) {
  const folder = process.env.E2E_SNAPS;
  if (!folder) return;
  await sleep(400);
  snapCount += 1;
  await session.panel.screenshot({ path: `${folder}/${String(snapCount).padStart(2, '0')}-${name}.png` });
}

before(async () => {
  mock = await startMockLlm(scenarios);
  extension = await launchExtension(mock);
  session = await openSession(extension, mock);
  await session.panel.setViewport({ width: 400, height: 1400 });
});

after(async () => {
  await session?.close().catch(() => {});
  await extension?.close();
  await mock?.close();
});

async function until(check, what, timeout = 20000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last) return last;
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${what}. Panel: ${(await session.panelText()).slice(0, 800)}`);
}

function clickByName(label) {
  return session.panel.evaluate(label => {
    const element = [...document.querySelectorAll('button, [role="menuitem"]')].find(
      el => el.innerText?.trim() === label || el.getAttribute('aria-label') === label,
    );
    element?.click();
    return Boolean(element);
  }, label);
}

function fillField(label, value) {
  return session.panel.evaluate(
    (label, value) => {
      document.querySelectorAll('details').forEach(group => (group.open = true));
      const field = [...document.querySelectorAll('label')]
        .find(el => el.innerText.trim().startsWith(label))
        ?.querySelector('input, textarea');
      if (!field) throw new Error(`No field "${label}"`);
      const proto = field.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    },
    label,
    value,
  );
}

const table = name =>
  session.panel.evaluate(
    name =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('avi-copilot');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const all = open.result.transaction(name).objectStore(name).getAll();
          all.onsuccess = () => resolve(all.result);
          all.onerror = () => reject(all.error);
        };
      }),
    name,
  );

async function openMenuItem(label, ready) {
  await session.panel.bringToFront();
  await clickByName('Menu');
  await sleep(300);
  await until(() => clickByName(label), `${label} in the menu`);
  await until(() => session.panel.evaluate(ready => document.body.innerText.includes(ready), ready), label);
}

async function openSetup() {
  await openMenuItem('Agents', 'Set up my team');
  await session.panel.evaluate(() => document.querySelector('[data-team-setup]').click());
  await session.panel.waitForSelector('[data-growth-team] [data-team-template="growth_lead"]', { timeout: 10000 });
}

test('a workspace gets a product', async () => {
  await session.panel.bringToFront();
  await clickByName('Menu');
  await sleep(300);
  await session.openAccountMenu();
  await until(() => clickByName('Workspaces'), 'Workspaces in the profile menu');
  await until(() => session.panel.evaluate(() => document.body.innerText.includes('Add workspace')), 'the list');
  assert.ok(await clickByName('Add workspace'));
  await fillField('Name', 'Rocket Shop');
  await fillField('Words that mean', 'rocket shop');
  assert.ok(await clickByName('Add the product this workspace sells'));
  await session.panel.waitForSelector('[data-testid="product-fields"]');
  await fillField('Site', 'https://rocketshop.test');
  assert.ok(await clickByName('Save'));
  await until(async () => (await extension.getStorage('products'))?.items?.['rocket-shop'], 'the product');
});

test('the team setup has a Growth team group, and a growth agent needs a workspace with a product', async () => {
  await openSetup();
  const group = await session.panel.evaluate(() => document.querySelector('[data-growth-team]').textContent);
  assert.match(group, /Growth team/);
  assert.match(group, /Growth Lead/);
  assert.match(group, /Product Marketing Manager/);
  assert.match(group, /Product Social Manager/);
  assert.match(group, /nothing is posted, sent, granted or spent without your click/);
  await session.panel.evaluate(() => document.querySelector('[data-team-template="growth_lead"]').click());
  await snap('growth-group');

  // No workspace picked: refused, and no agent is made
  await session.panel.evaluate(() => document.querySelector('[data-team-create]').click());
  await until(
    () => session.panel.evaluate(() => document.body.innerText.includes('The growth team works for one product')),
    'the refusal',
  );
  assert.equal((await table('agents')).filter(agent => agent.template === 'growth_lead').length, 0);

  // The product's workspace: a draft of the Growth Lead, with the growth personality, in the browser
  await session.panel.evaluate(() => {
    const select = document.querySelector('[data-team-setup-form] select, form select');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'rocket-shop');
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await session.panel.evaluate(() => document.querySelector('[data-team-create]').click());
  const lead = await until(
    async () => (await table('agents')).find(agent => agent.template === 'growth_lead') ?? null,
    'the Growth Lead draft',
  );
  assert.equal(lead.status, 'draft');
  assert.equal(lead.workspaceId, 'rocket-shop');
  assert.equal(lead.executor, 'browser');
  assert.equal(lead.personalityId, 'growth');
  await snap('lead-draft');
});

test('the other two start the same way, each with its own personality', async () => {
  await openSetup();
  await session.panel.evaluate(() => {
    document.querySelector('[data-team-template="growth_marketing"]').click();
    document.querySelector('[data-team-template="growth_social"]').click();
    const select = document.querySelector('form select');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'rocket-shop');
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await session.panel.evaluate(() => document.querySelector('[data-team-create]').click());
  const made = await until(async () => {
    const agents = (await table('agents')).filter(agent =>
      ['growth_marketing', 'growth_social'].includes(agent.template),
    );
    return agents.length === 2 ? agents : null;
  }, 'the two drafts');
  const by = Object.fromEntries(made.map(agent => [agent.template, agent]));
  assert.equal(by.growth_marketing.personalityId, 'positioning');
  assert.equal(by.growth_social.personalityId, 'build_in_public');
  for (const agent of made) {
    assert.equal(agent.status, 'draft');
    assert.equal(agent.workspaceId, 'rocket-shop');
    assert.equal(agent.executor, 'browser');
  }
  await snap('team-drafts');
});

test('a sorted bug waits in the Inbox as a P0 issue, and a customer email is sent back by code', async () => {
  await openMenuItem('New chat', '');
  await session.panel.waitForSelector('textarea', { timeout: 10000 });
  mock.start('sort-feedback');
  const text = 'Rocket shop feedback. Run the scripted scenario sort-feedback.';
  await session.send(text);
  await until(
    async () => (await readThreads(session.panel)).find(item => item.title?.startsWith(text.slice(0, 20))),
    'the chat',
  );
  await session.waitForEnd(40000);

  const told = mock.runs.get('sort-feedback').requests.join('\n');
  assert.match(told, /Sorted as bug, P0 \(cannot sign in\)/);
  assert.match(told, /Refused by a rule in code: The summary holds an email address/);
  assert.match(told, /Feedback fb-1 was sorted before/);

  const items = await table('teamItems');
  assert.deepEqual(
    items.map(item => `${item.action}:${item.title}:${item.status}`),
    ['customer_issue:[P0] Magic link sign-in never arrives:queued'],
  );
  assert.equal((await table('teamFeedback')).length, 1, 'the refused one is not recorded as sorted');

  await openMenuItem('Inbox', 'Approvals');
  await until(
    () => session.panel.evaluate(() => document.body.innerText.includes('[P0] Magic link sign-in never arrives')),
    'the issue in the Inbox',
  );
  await snap('inbox-p0');
  // The issue waits for the user, so it was worth a notification: held, as in every test, and none reached the Mac
  assert.ok(
    (await heldNotifications(session.panel)).some(id => id.startsWith('inbox:') && id.includes('customer_issue')),
    'the issue’s notification was held, not shown',
  );
  // The row opens to the whole issue, priority first, ready for the user's click
  await session.panel.evaluate(() =>
    [...document.querySelectorAll('button[aria-label]')]
      .find(button => button.getAttribute('aria-label').includes('[P0] Magic link'))
      .click(),
  );
  await until(
    () => session.panel.evaluate(() => document.body.innerText.includes('Label: from-customer')),
    'the issue opened',
  );
  await snap('issue-open');
});

test('a notification’s click opens the item that needs the user, or says it is gone', async () => {
  const held = await session.panel.evaluate(
    async () => (await chrome.storage.session.get('os-notifications-held-log'))['os-notifications-held-log'] ?? [],
  );
  const issue = held.find(entry => entry.id.includes('customer_issue'));
  assert.equal(issue?.target?.kind, 'inbox', 'the issue’s notification opens its Inbox item');
  // What the click does (src/background/notices/click.ts), while the panel shows something else
  const click = target =>
    session.panel.evaluate(
      target => chrome.storage.session.set({ 'open-target': { ...target, at: Date.now() } }),
      target,
    );
  await openMenuItem('New chat', '');
  await click(issue.target);
  await until(
    () =>
      session.panel.evaluate(
        () =>
          document.body.innerText.includes('Label: from-customer') &&
          Boolean(document.querySelector('[data-needs-you-look]')),
      ),
    'the issue open, its Approve shown',
  );
  // Approve is in view but not focused: one stray Return would approve an issue he has not read
  assert.equal(
    await session.panel.evaluate(() => document.activeElement?.hasAttribute('data-needs-you-look') ?? false),
    false,
  );
  await snap('notification-click-item');

  // Opened from cold: with no panel open, the click is left for the panel, which takes it when it loads
  const panelUrl = session.panel.url();
  await session.panel.goto('about:blank');
  await extension.options.evaluate(
    target => chrome.storage.session.set({ 'open-target': { ...target, at: Date.now() } }),
    issue.target,
  );
  await session.panel.goto(panelUrl);
  await until(
    () => session.panel.evaluate(() => document.body.innerText.includes('Label: from-customer')),
    'the issue open after the panel opened',
  );

  // An item that is gone says so, over what is unread
  await click({ kind: 'inbox', itemId: 'answered|already' });
  await until(
    () => session.panel.evaluate(() => document.body.innerText.includes('not in the Inbox any more')),
    'the gone note',
  );

  // A chat: it opens; a chat that is gone says so and shows the Inbox
  const [chat] = await readThreads(session.panel);
  await click({ kind: 'thread', threadId: chat.id });
  await until(
    () => session.panel.evaluate(title => document.body.innerText.includes(title.slice(0, 20)), chat.title ?? ''),
    'the chat open',
  );
  await click({ kind: 'thread', threadId: 'gone-chat' });
  await until(
    () => session.panel.evaluate(() => document.body.innerText.includes('That chat is not here any more')),
    'the chat gone note',
  );
  assert.deepEqual(
    await session.panel.evaluate(async () => (await chrome.storage.session.get('open-target'))['open-target'] ?? null),
    null,
    'each click is taken once',
  );
});

test('the Marketing Manager drafts outreach that waits, says "not set" for the sender, and skips an unsubscribed address', async () => {
  await openMenuItem('New chat', '');
  await session.panel.waitForSelector('textarea', { timeout: 10000 });
  mock.start('outreach');
  const text = 'Rocket shop outreach. Run the scripted scenario outreach.';
  await session.send(text);
  await until(
    async () => (await readThreads(session.panel)).find(item => item.title?.startsWith(text.slice(0, 20))),
    'the chat',
  );
  await session.waitForEnd(40000);

  const told = mock.runs.get('outreach').requests.join('\n');
  assert.match(told, /do-not-write list \(unsubscribed\)/);
  assert.match(told, /Refused by a rule in code: That address asked not to be written to/);
  assert.match(told, /cannot go out until the sender address and the postal address are set/);

  const emails = (await table('teamItems')).filter(item => item.action === 'outreach_email');
  assert.deepEqual(
    emails.map(item => `${item.target}:${item.mode}:${item.status}`),
    ['ada@acme.test:batch:queued'],
  );
  assert.match(emails[0].body, /sender: not set/);
  assert.match(emails[0].body, /Postal address: not set/);

  await openMenuItem('Inbox', 'Approvals');
  await until(
    () => session.panel.evaluate(() => document.body.innerText.includes('Your launch checklist')),
    'the draft in the Inbox',
  );
  await session.panel.evaluate(() =>
    [...document.querySelectorAll('button[aria-label]')]
      .find(button => button.getAttribute('aria-label').includes('Your launch checklist'))
      ?.click(),
  );
  await until(
    () => session.panel.evaluate(() => document.body.innerText.includes('sender: not set')),
    'the draft opened',
  );
  await snap('outreach-open');
});

test("the Growth Lead's standup: each agent's note, the off-plan work named, in the Inbox as Growth standup", async () => {
  // Switch the three on: each waits for review as a draft until the user creates it
  await openMenuItem('Agents', 'Set up my team');
  for (const name of ['Product Marketing Manager', 'Product Social Manager', 'Growth Lead']) {
    await until(() => session.panel.evaluate(() => document.body.innerText.includes('Set up my team')), 'the list');
    await until(
      () =>
        session.panel.evaluate(name => {
          const row = [...document.querySelectorAll('button')].find(button => button.innerText.includes(name));
          row?.click();
          return Boolean(row);
        }, name),
      `the ${name} row`,
    );
    await until(() => clickByName('Create'), `Create for ${name}`);
    await until(
      async () => (await table('agents')).find(agent => agent.name === name && agent.status === 'active'),
      `${name} switched on`,
    );
    // Back to the list, except after the Lead: its page has the standup
    if (name !== 'Growth Lead') await until(() => clickByName('Back to agents'), 'back');
  }

  // The Lead's page has the button; the standup runs now, through the scripted models
  await session.panel.waitForSelector('[data-standup-run]', { timeout: 10000 }).catch(async () => {
    await openMenuItem('Agents', 'Set up my team');
    await session.panel.evaluate(() =>
      [...document.querySelectorAll('button')].find(button => button.innerText.includes('Growth Lead'))?.click(),
    );
    await session.panel.waitForSelector('[data-standup-run]', { timeout: 10000 });
  });
  await session.panel.evaluate(() => document.querySelector('[data-standup-run]').click());
  await until(
    () =>
      session.panel.evaluate(() =>
        document.querySelector('[data-standup-message]')?.textContent.includes('in the Inbox as "Growth standup"'),
      ),
    'the standup to finish',
    60000,
  );
  await snap('standup-done');

  // Once a day: a second click says it already ran
  await session.panel.evaluate(() => document.querySelector('[data-standup-run]').click());
  await until(
    () =>
      session.panel.evaluate(() =>
        document.querySelector('[data-standup-message]')?.textContent.includes('already ran'),
      ),
    'already ran',
  );

  await openMenuItem('Inbox', 'Approvals');
  await until(() => session.panel.evaluate(() => document.body.innerText.includes('Growth standup')), 'the standup');
  await session.panel.evaluate(() =>
    [...document.querySelectorAll('button[aria-label]')]
      .find(button => button.getAttribute('aria-label').includes('Growth standup'))
      ?.click(),
  );
  await until(
    () => session.panel.evaluate(() => document.body.innerText.includes('Off plan (2)')),
    'the standup opened',
  );
  const text = await session.panelText();
  assert.match(text, /Growth Lead: "Tidy the issue labels" \(labels are a mess\)/);
  assert.match(text, /Product Social Manager: "Reply on Hacker News threads"/);
  assert.match(text, /No reading yesterday or in the last 7 days: signups/);
  await snap('standup-open');

  const inbox = await table('inbox');
  assert.ok(inbox.some(item => item.title.startsWith('Growth plan · Rocket Shop · week of')));
});

test("the morning brief has a Team section from the morning's standup", async () => {
  const reply = await session.panel.evaluate(() => chrome.runtime.sendMessage({ type: 'brief_make' }));
  assert.ok(reply?.threadId, `the brief was made: ${JSON.stringify(reply)}`);
  const said = (await table('messages'))
    .filter(message => message.threadId === reply.threadId)
    .map(message => message.content)
    .join('\n');
  assert.match(said, /\*\*Team · Rocket Shop\*\*\nYesterday was quiet/);
  assert.match(said, /Off plan \(2\): Growth Lead: "Tidy the issue labels"/);

  // The brief as the user opens it
  await session.panel.evaluate(threadId => chrome.storage.session.set({ 'open-thread': threadId }), reply.threadId);
  await session.panel.reload();
  await until(() => session.panel.evaluate(() => document.body.innerText.includes('Team · Rocket Shop')), 'the brief');
  await session.panel.evaluate(() =>
    [...document.querySelectorAll('strong, b, p')]
      .find(el => el.textContent.includes('Team · Rocket Shop'))
      ?.scrollIntoView(),
  );
  await snap('brief-team');
});
