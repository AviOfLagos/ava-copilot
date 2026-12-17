import { describe, expect, it, vi } from 'vitest';
import { StayAwake } from '../stayAwake';

describe('keeping the computer awake while a task runs (#434)', () => {
  it('holds while a task runs, once, and lets go when the last one ends', () => {
    const power = { requestKeepAwake: vi.fn(), releaseKeepAwake: vi.fn() };
    const awake = new StayAwake(power);
    // A worker that started again lets go of any hold from before
    expect(power.releaseKeepAwake).toHaveBeenCalledTimes(1);
    awake.set(1);
    awake.set(2);
    expect(power.requestKeepAwake).toHaveBeenCalledTimes(1);
    expect(power.requestKeepAwake).toHaveBeenCalledWith('system');
    expect(awake.holding).toBe(true);
    awake.set(1);
    expect(power.releaseKeepAwake).toHaveBeenCalledTimes(1);
    awake.set(0);
    expect(power.releaseKeepAwake).toHaveBeenCalledTimes(2);
    expect(awake.holding).toBe(false);
  });

  it('does nothing without the power API', () => {
    const awake = new StayAwake(undefined);
    awake.set(3);
    expect(awake.holding).toBe(false);
  });
});
