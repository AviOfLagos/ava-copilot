import { describe, expect, it } from 'vitest';
import { SharedPoller } from '../views/settings-common/poller';

function harness(results: (() => Promise<number>)[]) {
  let reads = 0;
  const pending: { fn: () => void; ms: number }[] = [];
  const poller = new SharedPoller<number>(() => results[Math.min(reads++, results.length - 1)](), 5000, 60_000, {
    set: (fn, ms) => {
      pending.push({ fn, ms });
      return pending.length as unknown as ReturnType<typeof setTimeout>;
    },
    clear: () => undefined,
  });
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));
  return { poller, pending, reads: () => reads, flush };
}

describe('the Settings sections’ shared read', () => {
  it('reads once for many sections', async () => {
    const { poller, reads, flush } = harness([async () => 1]);
    const seen: unknown[] = [];
    for (let i = 0; i < 11; i++) poller.subscribe(loaded => seen.push(loaded));
    await flush();
    expect(reads()).toBe(1);
    expect(seen.filter(item => (item as { state: string }).state === 'ok')).toHaveLength(11);
  });

  it('waits longer after each failed read, and back to normal after a good one', async () => {
    const busy = async () => {
      throw new Error('Too many requests');
    };
    const { poller, pending, flush } = harness([busy, busy, busy, async () => 1]);
    poller.subscribe(() => undefined);
    await flush();
    expect(pending.at(-1)?.ms).toBe(10_000);
    pending.at(-1)!.fn();
    await flush();
    expect(pending.at(-1)?.ms).toBe(20_000);
    pending.at(-1)!.fn();
    await flush();
    expect(pending.at(-1)?.ms).toBe(40_000);
    pending.at(-1)!.fn();
    await flush();
    expect(pending.at(-1)?.ms).toBe(5000);
  });

  it('stops reading when no section is shown', async () => {
    const { poller, pending, flush } = harness([async () => 1]);
    const stop = poller.subscribe(() => undefined);
    stop();
    await flush();
    expect(pending).toHaveLength(0);
  });
});
