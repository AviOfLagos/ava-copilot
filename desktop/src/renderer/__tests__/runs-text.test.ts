import { describe, expect, it } from 'vitest';
import { count, duration, outcomeLine, runsCsv } from '../views/settings-runs/runs-text';
import type { RunLogEntry } from '@protocol';

const run = (over: Partial<RunLogEntry> = {}): RunLogEntry => ({
  id: 1,
  at: Date.UTC(2026, 11, 8, 9, 0),
  kind: 'chat',
  provider: 'openai',
  model: 'gpt-x',
  tokensIn: 1200,
  tokensOut: 300,
  ms: 4200,
  outcome: 'done',
  failure: null,
  steps: 2,
  retries: 0,
  retryWhy: null,
  ...over,
});

describe('Settings › Runs words (#179)', () => {
  it('says numbers and times briefly', () => {
    expect(count(950)).toBe('950');
    expect(count(1234)).toBe('1.2k');
    expect(count(48_000)).toBe('48k');
    expect(count(3_400_000)).toBe('3.4M');
    expect(count(null)).toBe('–');
    expect(duration(860)).toBe('0.9 s');
    expect(duration(75_000)).toBe('1 min 15 s');
  });

  it('says how a run ended, why it failed and why it was tried again', () => {
    expect(outcomeLine(run())).toBe('Done');
    expect(outcomeLine(run({ outcome: 'failed', failure: 'quota' }))).toBe('Failed: out of credit');
    expect(outcomeLine(run({ retries: 2, retryWhy: 'busy' }))).toBe('Done, tried again 2× (provider busy)');
    expect(outcomeLine(run({ outcome: 'stopped' }))).toBe('Stopped');
  });

  it('exports CSV oldest first, quoting what needs it', () => {
    const csv = runsCsv([run({ id: 2, at: Date.UTC(2026, 11, 8, 10) }), run({ model: 'a,"b"' })]);
    const lines = csv.trim().split('\n');
    expect(lines[0]).toBe('time,kind,provider,model,tokens_in,tokens_out,ms,outcome,failure,steps,retries,retry_why');
    expect(lines[1]).toBe('2026-12-08T09:00:00.000Z,chat,openai,"a,""b""",1200,300,4200,done,,2,0,');
    expect(lines[2].startsWith('2026-12-08T10:00:00.000Z')).toBe(true);
  });
});
