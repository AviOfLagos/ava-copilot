import type { CalendarAccess } from '@protocol';
import type { BrainView } from '../shared/ipc';

/** "Get Ava ready" (docs/desktop-app.md §7.11): each row's state in plain words, from what was read. No React. */

export type RowState = 'done' | 'todo' | 'off';
export type RowId = 'brain' | 'microphone' | 'calendar' | 'model' | 'extension';

export interface ReadyRow {
  id: RowId;
  title: string;
  state: RowState;
  line: string;
  // A permission macOS can still be asked for, with "Allow everything" or its own button
  askable: boolean;
}

export interface ReadyInput {
  brain: BrainView | null;
  microphone: string;
  // null: not known (Ava Brain does not answer, or this is not a Mac)
  calendar: CalendarAccess | null;
}

const SETTINGS = 'System Settings › Privacy & Security';

export function readyRows({ brain, microphone, calendar }: ReadyInput): ReadyRow[] {
  const on = brain?.state === 'on';
  const rows: ReadyRow[] = [];
  rows.push(
    on
      ? { id: 'brain', title: 'Ava Brain', state: 'done', line: `Running (${brain.version}).`, askable: false }
      : {
          id: 'brain',
          title: 'Ava Brain',
          state: brain ? 'off' : 'todo',
          line: brain?.state === 'off' ? `Starting… ${brain.message}` : 'Starting…',
          askable: false,
        },
  );
  rows.push(
    microphone === 'granted'
      ? { id: 'microphone', title: 'Microphone', state: 'done', line: 'Allowed, for voice.', askable: false }
      : microphone === 'not-determined'
        ? {
            id: 'microphone',
            title: 'Microphone',
            state: 'todo',
            line: 'So you can talk to Ava. macOS asks once.',
            askable: true,
          }
        : {
            id: 'microphone',
            title: 'Microphone',
            state: 'off',
            line: `Turned off. To use voice, turn Ava on in ${SETTINGS} › Microphone.`,
            askable: false,
          },
  );
  rows.push(
    calendar === 'granted'
      ? {
          id: 'calendar',
          title: 'Calendar',
          state: 'done',
          line: 'Allowed. Ava reads it, never changes it.',
          askable: false,
        }
      : calendar === 'not_determined'
        ? {
            id: 'calendar',
            title: 'Calendar',
            state: 'todo',
            line: 'So Ava knows your meetings. Read only; macOS asks once.',
            askable: true,
          }
        : calendar === null || calendar === 'unavailable'
          ? {
              id: 'calendar',
              title: 'Calendar',
              state: 'todo',
              line: 'Asked once Ava Brain is running.',
              askable: false,
            }
          : {
              id: 'calendar',
              title: 'Calendar',
              state: 'off',
              line: `Turned off. To let Ava see your meetings, turn Ava on in ${SETTINGS} › Calendars.`,
              askable: false,
            },
  );
  rows.push(
    on && brain.assistantReady
      ? { id: 'model', title: 'Model', state: 'done', line: 'Ava has a model that answers.', askable: false }
      : {
          id: 'model',
          title: 'Model',
          state: 'todo',
          line: 'Add your API key in Settings › Model, or connect your browser: Ava uses the model and key you set there.',
          askable: false,
        },
  );
  rows.push(
    on && brain.browserOpen
      ? { id: 'extension', title: 'Your browser', state: 'done', line: 'Connected.', askable: false }
      : {
          id: 'extension',
          title: 'Your browser',
          state: 'todo',
          line: 'In your browser, open Ava and click “Pair with Ava Brain on this Mac” once. It stays connected after that.',
          askable: false,
        },
  );
  return rows;
}
