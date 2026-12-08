import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startMockLlm } from './mock-llm.mjs';
import { launchExtension, openSession } from './harness.mjs';

/**
 * Browser control (#267): drag, scrolling sideways and inside a box, a click on a button the page drew again,
 * a click on a button a loading veil covers for a moment, and a JavaScript confirm dialog. The real extension,
 * the controls page and a scripted model. A step may change the page between the model reading it and acting,
 * which is how a slow or redrawn page looks to the agent.
 */

const done = () => [{ done: { text: 'Scripted steps complete.', success: true } }];

// The page of the running scenario, for steps that change it before they act
let web;

const scenarios = {
  'html5-drag': [
    page => [
      {
        drag_and_drop: {
          intent: 'Move Task A to Done',
          index: page.find('div', 'Task A card'),
          target_text: 'Done',
        },
      },
    ],
    done,
  ],
  'pointer-drag': [
    page => [
      {
        drag_and_drop: {
          intent: 'Drop the handle on the target',
          index: page.find('div', 'Drag handle'),
          target_text: 'Drop here',
        },
      },
    ],
    done,
  ],
  'redrawn-click': [
    async page => {
      const index = page.find('button', 'Open report');
      await web.evaluate(() => window.redrawResults());
      return [{ click_element: { intent: 'Open the report', index } }];
    },
    done,
  ],
  'veiled-click': [
    async page => {
      const index = page.find('button', 'Save draft');
      await web.evaluate(() => window.veilSave(1500));
      return [{ click_element: { intent: 'Save the draft', index } }];
    },
    done,
  ],
  'scroll-sideways': [
    () => [{ scroll: { intent: 'Next slide', direction: 'right', text: 'Slide 1' } }],
    () => [{ scroll: { intent: 'Read on', direction: 'down', amount: 2, text: 'Item 1' } }],
    done,
  ],
  // #270: a button the page turns off for 1 s. A disabled button is not in the page's elements, so the click fails at
  // once; the one retry 1.5 s later finds it again and clicks it.
  'late-enable': [
    async page => {
      const index = page.find('button', 'Mark ready');
      await web.evaluate(() => window.disableFor(1000));
      return [{ click_element: { intent: 'Mark it ready', index } }];
    },
    done,
  ],
  // #270: the model keeps naming an element that is not there. The third identical failure tells it to change course.
  'missing-element': [
    () => [{ click_element: { intent: 'Unlock', index: 999 } }],
    () => [{ click_element: { intent: 'Unlock', index: 999 } }],
    () => [{ click_element: { intent: 'Unlock', index: 999 } }],
    done,
  ],
  'confirm-dialog': [
    page => [{ click_element: { intent: 'Clear the filters', index: page.find('button', 'Clear filters') } }],
    () => [{ handle_dialog: { intent: 'Agree to clear them', accept: true } }],
    done,
  ],
};

let mock;
let extension;
const outcomes = [];

before(async () => {
  mock = await startMockLlm(scenarios);
  mock.fixtureUrl = mock.fixtureUrl.replace('fixture.html', 'controls.html');
  extension = await launchExtension(mock);
});

after(async () => {
  const passed = outcomes.filter(outcome => outcome.ok).length;
  console.log(`browser-control cases: ${passed}/${outcomes.length} passed`);
  for (const outcome of outcomes) console.log(`  ${outcome.ok ? 'PASS' : 'FAIL'} ${outcome.name}`);
  await extension?.close();
  await mock?.close();
});

async function run(name) {
  mock.start(name);
  const session = await openSession(extension, mock);
  web = session.web;
  await session.send(`Run the scripted scenario ${name}.`);
  await session.waitForEnd(150000);
  return session;
}

const status = session => session.web.evaluate(() => document.getElementById('status').textContent);

async function check(name, verify) {
  const session = await run(name);
  try {
    await verify(session);
    outcomes.push({ name, ok: true });
  } catch (error) {
    outcomes.push({ name, ok: false });
    // Say what the run did, so a failure explains itself
    const lastCall = mock.run.navigatorCalls.at(-1) ?? '';
    console.log(`[${name}] model errors: ${JSON.stringify(mock.run.errors)}`);
    console.log(`[${name}] last state: ${lastCall.slice(-1500)}`);
    console.log(`[${name}] panel: ${(await session.panelText()).slice(0, 800)}`);
    throw error;
  } finally {
    await session.close();
  }
}

test('a card is dragged to another column (HTML5 drag and drop)', () =>
  check('html5-drag', async session => assert.equal(await status(session), 'Task A is in Done')));

test('a handle is dragged with real mouse movement', () =>
  check('pointer-drag', async session => assert.equal(await status(session), 'Handle dropped on target')));

test('a click on a button the page drew again finds it again', () =>
  check('redrawn-click', async session => assert.equal(await status(session), 'Report opened')));

test('a click on a button covered for a moment waits for it', () =>
  check('veiled-click', async session => assert.equal(await status(session), 'Saved')));

test('scroll moves a carousel sideways and a box down', () =>
  check('scroll-sideways', async session => {
    const [left, top] = await session.web.evaluate(() => [
      document.getElementById('carousel').scrollLeft,
      document.getElementById('feed').scrollTop,
    ]);
    assert.ok(left > 0, `carousel scrolled sideways (scrollLeft ${left})`);
    assert.ok(top > 0, `feed scrolled down (scrollTop ${top})`);
  }));

test('a confirm dialog is reported and answered', () =>
  check('confirm-dialog', async session => assert.equal(await status(session), 'Filters cleared')));

test('a button the page turns on late is clicked by one automatic retry', () =>
  check('late-enable', async session => {
    assert.equal(await status(session), 'Ready');
    // The model never saw a failure: one step, then done
    assert.equal(mock.run.navigatorCalls.length, 2);
  }));

test('the third identical failure tells the model to stop retrying', () =>
  check('missing-element', async () => {
    const afterThird = mock.run.navigatorPrompts[3] ?? '';
    assert.match(afterThird, /\[element_not_found\]/);
    assert.match(afterThird, /failed 3 times the same way/);
  }));
