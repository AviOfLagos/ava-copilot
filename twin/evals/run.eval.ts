import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildWorld } from './harness';
import type { World } from './harness';
import {
  appsMetrics,
  groupMetrics,
  importAgain,
  importMetrics,
  lookalikeMetrics,
  nextMetrics,
  peopleMetrics,
  privacyMetrics,
  replyMetrics,
  seenMetrics,
  styledMetrics,
  voiceMetrics,
  waitingMetrics,
} from './metrics';
import type { Metric } from './metrics';

/**
 * The eval run (docs/twin/evaluation.md): `pnpm eval`. It builds the made-up corpus, lets the twin read it, and
 * measures. A number may not break its hard bound, and may not be worse than the accepted baseline by more than the
 * tolerance. `pnpm eval:update` accepts the current numbers as the new baseline; the diff of baseline.json in a PR
 * is the record of what a change did.
 */

const here = dirname(fileURLToPath(import.meta.url));
const baselineFile = join(here, 'baseline.json');
const TOLERANCE = 0.02;

let world: World;
const metrics: Metric[] = [];

beforeAll(async () => {
  world = await buildWorld();
  // Order matters: what reads the twin as imported comes before what answers questions or changes settings
  metrics.push(...importMetrics(world));
  metrics.push(...(await importAgain(world)));
  metrics.push(...peopleMetrics(world));
  world.twin.voice.rebuild({ note: 'eval, after answers' });
  metrics.push(...groupMetrics(world));
  metrics.push(...voiceMetrics(world));
  metrics.push(...(await replyMetrics(world)));
  metrics.push(...nextMetrics(world));
  metrics.push(...(await styledMetrics(world)));
  metrics.push(...(await privacyMetrics(world)));
  metrics.push(...(await lookalikeMetrics()));
  metrics.push(...(await seenMetrics()));
  metrics.push(...waitingMetrics());
  metrics.push(...(await appsMetrics()));
}, 120_000);

afterAll(() => world?.close());

describe('twin evals', () => {
  it('measured every part', () => {
    const names = metrics.map(metric => metric.name);
    for (const part of ['import.', 'people.', 'voice.', 'reply.', 'next.', 'privacy.']) {
      expect(
        names.some(name => name.startsWith(part)),
        part,
      ).toBe(true);
    }
  });

  it('keeps every hard bound', () => {
    const broken = metrics.filter(
      metric =>
        (metric.must?.atLeast !== undefined && metric.value < metric.must.atLeast) ||
        (metric.must?.atMost !== undefined && metric.value > metric.must.atMost),
    );
    expect(broken.map(metric => `${metric.name} = ${metric.value}`)).toEqual([]);
  });

  it('is no worse than the accepted baseline', () => {
    if (process.env.TWIN_EVAL_UPDATE === '1' || !existsSync(baselineFile)) return;
    const baseline = JSON.parse(readFileSync(baselineFile, 'utf8')) as Record<string, number>;
    const worse = metrics.filter(metric => {
      const was = baseline[metric.name];
      if (was === undefined) return false;
      const slack = Math.max(TOLERANCE, Math.abs(was) * TOLERANCE);
      return metric.better === 'higher' ? metric.value < was - slack : metric.value > was + slack;
    });
    expect(worse.map(metric => `${metric.name}: ${baseline[metric.name]} → ${metric.value}`)).toEqual([]);
    // A metric that disappeared is a check that stopped running
    const gone = Object.keys(baseline).filter(name => !metrics.some(metric => metric.name === name));
    expect(gone).toEqual([]);
  });

  it('writes the report', () => {
    const width = Math.max(...metrics.map(metric => metric.name.length));
    const lines = metrics.map(
      metric =>
        `${metric.name.padEnd(width)}  ${String(metric.value).padStart(7)}  ${metric.better === 'higher' ? '↑' : '↓'}  ${metric.note}`,
    );
    const { corpus } = world;
    console.log(
      `\nTwin evals: ${corpus.people.length} made-up people, ${corpus.written.messages} messages, ${corpus.holdout.length} held-back replies\n${lines.join('\n')}\n`,
    );
    const values = `${JSON.stringify(Object.fromEntries(metrics.map(metric => [metric.name, metric.value])), null, 2)}\n`;
    writeFileSync(join(here, 'last-run.json'), values);
    if (process.env.TWIN_EVAL_UPDATE === '1') writeFileSync(baselineFile, values);
  });
});
