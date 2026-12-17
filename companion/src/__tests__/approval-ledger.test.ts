import { describe, expect, it } from 'vitest';
import { ApprovalLedger, inputHash } from '../sessions/guard';

const hash = (_tool: string, input: unknown) => inputHash(input);

describe('ApprovalLedger (#437)', () => {
  it('never reopens a request he already answered, when the stream is replayed', () => {
    const ledger = new ApprovalLedger(() => 1000);
    ledger.requested('s1', 'int_1', 'call_1', 'gh', { a: 1 });
    expect(ledger.answered('s1', 'int_1', false, hash)).not.toBeNull();
    // The window reconnects: eve replays the stream from the start
    ledger.requested('s1', 'int_1', 'call_1', 'gh', { a: 1 });
    expect(ledger.answered('s1', 'int_1', true, hash)).toBeNull();
    expect(ledger.consume('s1', 'call_1', 'gh', inputHash({ a: 1 }))).toBe(false);
  });

  it('closes a request eve settled on its own, and keeps it closed on replay', () => {
    const ledger = new ApprovalLedger(() => 1000);
    ledger.requested('s1', 'int_1', 'call_1', 'gh', {});
    ledger.resolved('s1', 'int_1');
    ledger.requested('s1', 'int_1', 'call_1', 'gh', {});
    expect(ledger.answered('s1', 'int_1', true, hash)).toBeNull();
  });

  it('takes the grant back when eve refuses the yes', () => {
    const ledger = new ApprovalLedger(() => 1000);
    ledger.requested('s1', 'int_1', 'call_1', 'gh', { a: 1 });
    const undo = ledger.answered('s1', 'int_1', true, hash);
    undo?.();
    expect(ledger.consume('s1', 'call_1', 'gh', inputHash({ a: 1 }))).toBe(false);
  });

  it('keeps a request to its own session', () => {
    const ledger = new ApprovalLedger(() => 1000);
    ledger.requested('s1', 'int_1', 'call_1', 'gh', {});
    expect(ledger.answered('s2', 'int_1', true, hash)).toBeNull();
    expect(ledger.answered('s1', 'int_1', true, hash)).not.toBeNull();
    expect(ledger.consume('s2', 'call_1', 'gh', inputHash({}))).toBe(false);
    expect(ledger.consume('s1', 'call_1', 'gh', inputHash({}))).toBe(true);
    expect(ledger.consume('s1', 'call_1', 'gh', inputHash({}))).toBe(false);
  });
});
