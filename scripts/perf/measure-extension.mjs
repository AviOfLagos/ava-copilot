// Measures the built extension in dist/: sizes per entry, side panel open time, service worker start,
// wake-ups at idle, content-script cost on a page load, and memory at idle. Numbers go to
// docs/perf/baseline-extension.md. Run after `pnpm build`:
//   node scripts/perf/measure-extension.mjs [--idle-minutes 10] [--runs 7] [--json out.json]
// It uses the e2e harness (Chrome for Testing, a scripted model on localhost); nothing leaves the machine.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { findChrome, launchExtension, sleep } from '../../e2e/harness.mjs';
import { startMockLlm } from '../../e2e/mock-llm.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dist = path.join(root, 'dist');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const RUNS = Number(arg('runs', 7));
const IDLE_MINUTES = Number(arg('idle-minutes', 10));
const median = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const kb = n => Math.round(n / 1024);

// ---- 1. Sizes ---------------------------------------------------------------------------------------------
function sizes() {
  const size = file => fs.statSync(path.join(dist, file)).size;
  const walk = dir =>
    fs.readdirSync(path.join(dist, dir), { withFileTypes: true }).flatMap(entry => {
      const rel = path.join(dir, entry.name);
      return entry.isDirectory() ? walk(rel) : [rel];
    });
  const all = walk('');
  const total = all.reduce((sum, f) => sum + size(f), 0);
  // A page loads its entry script and every chunk it preloads before it can draw
  const eager = html => {
    const text = fs.readFileSync(path.join(dist, html), 'utf8');
    const files = [...text.matchAll(/(?:src|href)="\/([^"]+\.(?:js|css))"/g)].map(m => m[1]);
    return { js: files.filter(f => f.endsWith('.js')).reduce((s, f) => s + size(f), 0), files };
  };
  const pages = Object.fromEntries(
    fs
      .readdirSync(dist)
      .filter(f => f.endsWith('.html'))
      .map(f => [f, kb(eager(f).js)]),
  );
  const manifest = JSON.parse(fs.readFileSync(path.join(dist, 'manifest.json'), 'utf8'));
  const content = (manifest.content_scripts ?? []).flatMap(c => c.js).reduce((s, f) => s + size(f), 0);
  const byKind = ext => all.filter(f => f.endsWith(ext)).reduce((s, f) => s + size(f), 0);
  return {
    totalKB: kb(total),
    files: all.length,
    backgroundKB: kb(size(manifest.background.service_worker)),
    contentScriptKB: kb(content),
    contentScripts: (manifest.content_scripts ?? []).length,
    eagerJsKBByPage: pages,
    wasmKB: kb(byKind('.wasm')),
    localesKB: kb(all.filter(f => f.startsWith('_locales')).reduce((s, f) => s + size(f), 0)),
    jsKB: kb(byKind('.js')),
  };
}

// ---- helpers -------------------------------------------------------------------------------------------
async function stopWorker(page, origin) {
  const session = await page.createCDPSession();
  const versions = [];
  session.on('ServiceWorker.workerVersionUpdated', e => versions.push(...e.versions));
  await session.send('ServiceWorker.enable');
  await sleep(300);
  for (const v of versions.filter(v => v.scriptURL.startsWith(origin) && v.runningStatus === 'running')) {
    await session.send('ServiceWorker.stopWorker', { versionId: v.versionId });
  }
  await session.detach();
}

// ---- 2. Runtime ------------------------------------------------------------------------------------------
async function runtime() {
  const mock = await startMockLlm({});
  const ext = await launchExtension(mock);
  const { browser, origin } = ext;
  const out = {};
  try {
    // Let first-run work settle
    await sleep(5000);

    // Side panel open: navigation start → the chat box is on screen
    const panelTimes = [];
    const panelDcl = [];
    for (let i = 0; i < RUNS; i++) {
      const page = await browser.newPage();
      const t0 = Date.now();
      try {
        await page.goto(`${origin}/sidepanel.html`);
        await page.waitForSelector('textarea', { timeout: 30000 });
      } catch (error) {
        // A tab the extension itself moved or closed under us: not a timing, try again
        console.error(`panel run ${i}: ${error.message}`);
        await page.close().catch(() => {});
        i--;
        continue;
      }
      panelTimes.push(Date.now() - t0);
      panelDcl.push(
        await page.evaluate(() => {
          const nav = performance.getEntriesByType('navigation')[0];
          return Math.round(nav.domContentLoadedEventEnd);
        }),
      );
      if (i === RUNS - 1) {
        await sleep(3000);
        const s = await page.createCDPSession();
        const heap = await s.send('Runtime.getHeapUsage');
        out.panelHeapMB = +(heap.usedSize / 1048576).toFixed(1);
        await s.detach();
      }
      await page.close();
    }
    out.panelOpenMs = median(panelTimes);
    out.panelDomContentLoadedMs = median(panelDcl);

    // Service worker: stop it, wake it with a port, time until its script has run (a worker target that answers)
    const helper = ext.options;
    const startTimes = [];
    for (let i = 0; i < RUNS; i++) {
      await stopWorker(helper, origin);
      await sleep(800);
      const bs = await browser.target().createCDPSession();
      const t0 = Date.now();
      await helper.evaluate(() => chrome.runtime.connect({ name: 'wake' }));
      // Puppeteer pauses new workers until a debugger lets them go; release it, then wait until its script has run
      // (an evaluate is answered only once the top-level script is done)
      let measured = false;
      while (!measured && Date.now() - t0 < 30000) {
        const { targetInfos } = await bs.send('Target.getTargets');
        const info = targetInfos.find(t => t.type === 'service_worker' && t.url.startsWith(origin));
        if (info) {
          const { sessionId } = await bs.send('Target.attachToTarget', { targetId: info.targetId, flatten: true });
          const ws = bs.connection().session(sessionId);
          await ws.send('Runtime.runIfWaitingForDebugger');
          await ws.send('Runtime.evaluate', { expression: '1' });
          startTimes.push(Date.now() - t0);
          await bs.send('Target.detachFromTarget', { sessionId });
          measured = true;
        } else await sleep(20);
      }
      await bs.detach();
    }
    out.workerStartMs = median(startTimes);

    // Worker memory and its alarms
    await sleep(3000);
    {
      const bs = await browser.target().createCDPSession();
      const { targetInfos } = await bs.send('Target.getTargets');
      const info = targetInfos.find(t => t.type === 'service_worker' && t.url.startsWith(origin));
      const { sessionId } = await bs.send('Target.attachToTarget', { targetId: info.targetId, flatten: true });
      const ws = bs.connection().session(sessionId);
      await ws.send('Runtime.runIfWaitingForDebugger');
      const heap = await ws.send('Runtime.getHeapUsage');
      out.workerHeapMB = +(heap.usedSize / 1048576).toFixed(1);
      const { result } = await ws.send('Runtime.evaluate', {
        expression:
          'chrome.alarms.getAll().then(a => JSON.stringify(a.map(x => ({ name: x.name, period: x.periodInMinutes ?? null }))))',
        awaitPromise: true,
      });
      const alarms = JSON.parse(result.value);
      out.alarms = alarms;
      out.alarmWakeupsPerHour = Math.round(
        alarms.reduce((s, a) => s + (a.period ? 60 / Math.max(a.period, 0.5) : 0), 0),
      );
      await bs.send('Target.detachFromTarget', { sessionId });
      await bs.detach();
    }

    // Idle: close every extension page, then watch the worker start and stop for a while
    if (IDLE_MINUTES > 0) {
      for (const p of await browser.pages()) if (p.url().startsWith(origin)) await p.close();
      const blank = (await browser.pages())[0] ?? (await browser.newPage());
      const session = await blank.createCDPSession();
      let starts = 0;
      let running = true;
      let runningSince = Date.now();
      let runningMs = 0;
      session.on('ServiceWorker.workerVersionUpdated', e => {
        for (const v of e.versions.filter(v => v.scriptURL.startsWith(origin))) {
          if (v.runningStatus === 'running' && !running) {
            running = true;
            starts++;
            runningSince = Date.now();
          } else if (v.runningStatus === 'stopped' && running) {
            running = false;
            runningMs += Date.now() - runningSince;
          }
        }
      });
      await session.send('ServiceWorker.enable');
      // Puppeteer would hold every restarted worker paused; release each one as it appears
      const bs = await browser.target().createCDPSession();
      await bs.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
      const t0 = Date.now();
      const deadline = t0 + IDLE_MINUTES * 60000;
      while (Date.now() < deadline) {
        const { targetInfos } = await bs.send('Target.getTargets');
        for (const info of targetInfos.filter(t => t.type === 'service_worker' && t.url.startsWith(origin))) {
          try {
            const { sessionId } = await bs.send('Target.attachToTarget', { targetId: info.targetId, flatten: true });
            await bs.connection().session(sessionId).send('Runtime.runIfWaitingForDebugger');
            await bs.send('Target.detachFromTarget', { sessionId });
          } catch {
            /* gone */
          }
        }
        await sleep(5000);
      }
      if (running) runningMs += Date.now() - runningSince;
      out.idleMinutes = IDLE_MINUTES;
      out.idleWorkerStartsPerHour = Math.round((starts * 60) / IDLE_MINUTES);
      out.idleWorkerAwakePct = Math.round((runningMs / (Date.now() - t0)) * 100);
      await session.detach();
      await bs.detach();
    }
  } finally {
    await ext.close();
    await mock.close();
  }

  // Content-script cost: the same page loaded with and without the extension
  out.contentScript = await contentCost(mock);
  return out;
}

async function scriptDuration(browser, url) {
  const results = [];
  for (let i = 0; i < RUNS; i++) {
    const page = await browser.newPage();
    const s = await page.createCDPSession();
    await s.send('Performance.enable');
    const t0 = Date.now();
    await page.goto(url, { waitUntil: 'load' });
    const load = Date.now() - t0;
    await sleep(300);
    const { metrics } = await s.send('Performance.getMetrics');
    const m = Object.fromEntries(metrics.map(x => [x.name, x.value]));
    results.push({ load, script: m.ScriptDuration * 1000, heap: m.JSHeapUsedSize });
    await page.close();
  }
  return {
    loadMs: median(results.map(r => r.load)),
    scriptMs: +median(results.map(r => r.script)).toFixed(1),
  };
}

async function contentCost() {
  const mock = await startMockLlm({});
  const url = mock.fixtureUrl;
  const ext = await launchExtension(mock);
  await sleep(4000);
  const withExt = await scriptDuration(ext.browser, url);
  await ext.close();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'avi-perf-plain-'));
  const plain = await puppeteer.launch({
    executablePath: findChrome(),
    headless: true,
    userDataDir: profile,
    pipe: true,
  });
  const without = await scriptDuration(plain, url);
  await plain.close();
  fs.rmSync(profile, { recursive: true, force: true });
  await mock.close();
  return { withExtension: withExt, withoutExtension: without };
}

const result = {
  when: new Date().toISOString(),
  sizes: sizes(),
  ...(process.argv.includes('--sizes-only') ? {} : await runtime()),
};
const json = arg('json');
if (json) fs.writeFileSync(json, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
process.exit(0);
