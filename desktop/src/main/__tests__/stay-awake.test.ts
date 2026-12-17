import { describe, expect, it } from 'vitest';
import { awakeLine, awakeState, BATTERY_FLOOR, batteryPercent } from '../stay-awake';

const base = { on: true, working: 2, onBattery: false, battery: null };

describe('keeping the Mac awake while Ava works (#434)', () => {
  it('holds only while Ava Brain has work in hand', () => {
    expect(awakeState(base)).toEqual({ hold: true, why: 'working', working: 2 });
    expect(awakeState({ ...base, working: 0 })).toEqual({ hold: false, why: 'idle', working: 0 });
  });

  it('never holds when he switched it off, or when Ava Brain does not answer', () => {
    expect(awakeState({ ...base, on: false }).hold).toBe(false);
    expect(awakeState({ ...base, on: false }).why).toBe('off');
    expect(awakeState({ ...base, working: null })).toEqual({ hold: false, why: 'no-brain', working: 0 });
  });

  it('lets the Mac sleep on a low battery, and holds on battery above the floor or plugged in', () => {
    expect(awakeState({ ...base, onBattery: true, battery: BATTERY_FLOOR - 1 })).toEqual({
      hold: false,
      why: 'battery',
      working: 2,
    });
    expect(awakeState({ ...base, onBattery: true, battery: BATTERY_FLOOR }).hold).toBe(true);
    // A battery the Mac does not report is no reason to let go
    expect(awakeState({ ...base, onBattery: true, battery: null }).hold).toBe(true);
    expect(awakeState({ ...base, onBattery: false, battery: 5 }).hold).toBe(true);
  });

  it('reads the battery from pmset', () => {
    expect(
      batteryPercent(
        "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1234)\t54%; discharging; 3:12 remaining present: true",
      ),
    ).toBe(54);
    expect(batteryPercent("Now drawing from 'AC Power'")).toBeNull();
  });

  it('says what it does, in his words', () => {
    expect(awakeLine({ hold: true, why: 'working', working: 1 })).toMatch(/^Keeping your Mac awake: .*1 thing\./);
    expect(awakeLine({ hold: true, why: 'working', working: 3 })).toContain('3 things');
    expect(awakeLine({ hold: false, why: 'battery', working: 1 })).toContain(`${BATTERY_FLOOR}%`);
    expect(awakeLine({ hold: false, why: 'idle', working: 0 })).toContain('only while she works');
  });
});
