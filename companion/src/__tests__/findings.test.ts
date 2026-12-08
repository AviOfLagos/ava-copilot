import { describe, expect, it } from 'vitest';
import type { RunLogEntry } from '@protocol';
import { FINDINGS_WINDOW_MS, findRunProblems, SLOW_MEDIAN_MS } from '../diagnostics/findings';

const NOW = 1_800_000_000_000;
let id = 0;
const run = (over: Partial<RunLogEntry> = {}): RunLogEntry => ({
  id: ++id,
  at: NOW - 60_000,
  kind: 'chat',
  provider: 'openai',
  model: 'gpt-test',
  tokensIn: 100,
  tokensOut: 50,
  ms: 2000,
  outcome: 'done',
  failure: null,
  steps: 1,
  retries: 0,
  retryWhy: null,
  ...over,
});

describe('self-diagnosis from the run log (#192)', () => {
  it('finds nothing in a healthy day, or with too little to go on', () => {
    expect(
      findRunProblems(
        Array.from({ length: 20 }, () => run()),
        NOW,
      ),
    ).toEqual([]);
    expect(findRunProblems([run({ ms: 90_000 }), run({ outcome: 'failed', failure: 'key' })], NOW)).toEqual([]);
  });

  it('a key that keeps being refused is one finding, with the fix and no content', () => {
    const runs = [...Array.from({ length: 3 }, () => run({ outcome: 'failed', failure: 'key' })), run()];
    const [finding] = findRunProblems(runs, NOW);
    expect(finding).toMatchObject({ id: 'runs-failing-key', title: 'Model calls keep failing (key)' });
    expect(finding.evidence).toBe('3 of 4 runs in the last day failed with "key" (openai/gpt-test).');
    expect(finding.fix).toMatch(/Models/);
  });

  it('slow answers: the middle answer over the line, from chat and WhatsApp only', () => {
    const slow = Array.from({ length: 5 }, (_, i) => run({ ms: SLOW_MEDIAN_MS + 1000 * (i + 1) }));
    expect(findRunProblems(slow, NOW).map(f => f.id)).toEqual(['runs-slow']);
    const jobs = Array.from({ length: 5 }, () => run({ kind: 'job', ms: 10 * 60_000 }));
    expect(findRunProblems(jobs, NOW)).toEqual([]);
    // An answer that browsed or waited for his click is slow for a reason no model fixes
    const withTools = Array.from({ length: 5 }, () => run({ ms: 120_000, steps: 4 }));
    expect(findRunProblems(withTools, NOW)).toEqual([]);
  });

  it('ignores background helpers, and keeps evidence short whatever a model is called', () => {
    const helpers = Array.from({ length: 5 }, () => run({ kind: 'helper', outcome: 'failed', failure: 'busy' }));
    expect(findRunProblems(helpers, NOW)).toEqual([]);
    const long = Array.from({ length: 3 }, (_, i) =>
      run({ outcome: 'failed', failure: 'unreachable', model: `http://localhost:11434/${'x'.repeat(300)}/${i}` }),
    );
    expect(findRunProblems(long, NOW)[0].evidence.length).toBeLessThanOrEqual(400);
  });

  it('retrying in a third of runs says the provider is busy; old runs do not count', () => {
    const runs = [
      ...Array.from({ length: 2 }, () => run({ retries: 1, retryWhy: 'busy' })),
      ...Array.from({ length: 4 }, () => run()),
      ...Array.from({ length: 10 }, () => run({ at: NOW - FINDINGS_WINDOW_MS - 1, retries: 2, retryWhy: 'busy' })),
    ];
    const findings = findRunProblems(runs, NOW);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      id: 'runs-retrying',
      evidence: '2 of 6 runs in the last day were tried again (busy).',
    });
  });
});
