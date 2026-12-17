/**
 * Keeping the Mac awake while Ava works (#434). Plain rules, no Electron, so they are tested on their own; main.ts
 * reads Ava Brain's work count now and then and holds `powerSaveBlocker.start('prevent-app-suspension')` while
 * `awakeState(...).hold` is true. The display may still sleep: only the Mac itself is kept from sleeping, and only
 * while work is in hand. On battery below BATTERY_FLOOR it lets the Mac sleep, and says so.
 */

export const STAY_AWAKE_FILE = 'stay-awake.json';
export const STAY_AWAKE_DEFAULTS = { on: true };
// How often Ava asks Ava Brain whether it is working
export const AWAKE_CHECK_MS = 20_000;
// Below this, on battery, the Mac may sleep even while Ava works
export const BATTERY_FLOOR = 20;

export type AwakeWhy = 'working' | 'off' | 'idle' | 'battery' | 'no-brain';

export interface AwakeState {
  hold: boolean;
  why: AwakeWhy;
  // Things Ava Brain has in hand; 0 when it could not say
  working: number;
}

export function awakeState(input: {
  // His switch in Settings › General
  on: boolean;
  // Ava Brain's work count; null when it did not answer, or is too old to say
  working: number | null;
  onBattery: boolean;
  // Percent; null when the Mac does not say (a Mac without a battery)
  battery: number | null;
}): AwakeState {
  const working = input.working ?? 0;
  if (!input.on) return { hold: false, why: 'off', working };
  if (input.working === null) return { hold: false, why: 'no-brain', working: 0 };
  if (working <= 0) return { hold: false, why: 'idle', working: 0 };
  if (input.onBattery && input.battery !== null && input.battery < BATTERY_FLOOR)
    return { hold: false, why: 'battery', working };
  return { hold: true, why: 'working', working };
}

/** The battery's percent from `pmset -g batt`, or null when it shows none. */
export function batteryPercent(pmset: string): number | null {
  const found = /\b(\d{1,3})%/.exec(pmset);
  if (!found) return null;
  const percent = Number(found[1]);
  return percent >= 0 && percent <= 100 ? percent : null;
}

/** The line under the switch in Settings › General, and the menu bar's line while it holds. */
export function awakeLine(state: AwakeState): string {
  switch (state.why) {
    case 'working':
      return `Keeping your Mac awake: Ava is working on ${state.working === 1 ? '1 thing' : `${state.working} things`}. The screen may still sleep.`;
    case 'battery':
      return `Ava is working, but your battery is below ${BATTERY_FLOOR}%, so your Mac may sleep. Plug it in to keep her going.`;
    case 'off':
      return 'Off: your Mac sleeps as usual, even while Ava works.';
    case 'no-brain':
      return 'Ava Brain is not answering, so your Mac sleeps as usual.';
    case 'idle':
      return 'Ava is not working on anything, so your Mac sleeps as usual. It stays awake only while she works.';
  }
}
