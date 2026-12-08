import { describe, expect, it } from 'vitest';
import { updateWords } from '../update-text';
import type { UpdateView } from '../../main/update-rules';

const view = (over: Partial<UpdateView>): UpdateView => ({
  version: '0.1.0',
  canUpdate: true,
  why: null,
  auto: true,
  status: { state: 'idle' },
  ...over,
});

describe('Settings › Updates in plain words (hand QA 2026-12-08)', () => {
  it('says once, without jargon, that a copy built on this Mac does not update from here', () => {
    const words = updateWords(
      view({
        canUpdate: false,
        why: 'This Ava.app was signed only for this Mac (ad hoc), so an update cannot be checked against it. Make it with the signing certificate (pnpm signing:setup) to take updates.',
        status: { state: 'error', message: 'Could not look for updates: GitHub answered 403.' },
      }),
    );
    expect(words.why).toMatch(/built on this Mac/);
    expect(words.why).not.toMatch(/ad hoc|pnpm|sign/i);
    expect(words.line).toBeNull();
    expect(words.error).toBe(false);
    expect(words.controls).toBe(false);
  });

  it('keeps the developer reason for Ava run from the source', () => {
    const why = 'This is Ava run from the source (pnpm start): it updates with git.';
    expect(updateWords(view({ canUpdate: false, why })).why).toBe(why);
  });

  it('turns a raw server answer into a plain line, and keeps other states', () => {
    const words = updateWords(
      view({ status: { state: 'error', message: 'Could not look for updates: GitHub answered 403.' } }),
    );
    expect(words.line).toMatch(/Could not reach the update server/);
    expect(words.line).not.toMatch(/GitHub|403/);
    expect(words.error).toBe(true);
    expect(updateWords(view({ status: { state: 'available', version: '0.2.0', notes: '' } } as never)).line).toBe(
      'Ava 0.2.0 is out.',
    );
    expect(updateWords(view({})).controls).toBe(true);
  });
});
