import { FAILURE_LABEL } from '@protocol';
import type { RunLogEntry } from '@protocol';

/** Words and the export for Settings › Runs (#179). Plain functions, tested on their own. */

const KIND: Record<RunLogEntry['kind'], string> = {
  chat: 'Chat',
  whatsapp: 'WhatsApp',
  job: 'Task',
  agent: 'Agent',
  helper: 'Background',
};

const RETRY: Record<NonNullable<RunLogEntry['retryWhy']>, string> = {
  'rate-limit': 'provider limiting',
  busy: 'provider busy',
  unreachable: 'no connection',
};

/** 1234 → "1.2k", 3_400_000 → "3.4M". */
export function count(value: number | null): string {
  if (value === null) return '–';
  if (value < 1000) return String(value);
  if (value < 1_000_000) return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}k`;
  return `${(value / 1_000_000).toFixed(1)}M`;
}

/** 850 → "0.9 s", 75_000 → "1 min 15 s". */
export function duration(ms: number): string {
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return seconds ? `${minutes} min ${seconds} s` : `${minutes} min`;
}

export const kindLabel = (kind: RunLogEntry['kind']) => KIND[kind];

/** How a run ended, with why it failed and why it was tried again. */
export function outcomeLine(run: RunLogEntry): string {
  const ended =
    run.outcome === 'done'
      ? 'Done'
      : run.outcome === 'stopped'
        ? 'Stopped'
        : `Failed${run.failure ? `: ${FAILURE_LABEL[run.failure].toLowerCase()}` : ''}`;
  const retried = run.retries ? `, tried again ${run.retries}× (${run.retryWhy ? RETRY[run.retryWhy] : 'busy'})` : '';
  return `${ended}${retried}`;
}

const cell = (value: string | number | null) => {
  const text = value === null ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** The runs as CSV, oldest first, for a spreadsheet. Content-free: the log holds no words of a chat. */
export function runsCsv(runs: readonly RunLogEntry[]): string {
  const head = [
    'time',
    'kind',
    'provider',
    'model',
    'tokens_in',
    'tokens_out',
    'ms',
    'outcome',
    'failure',
    'steps',
    'retries',
    'retry_why',
  ];
  const lines = [...runs]
    .sort((a, b) => a.at - b.at)
    .map(run =>
      [
        new Date(run.at).toISOString(),
        run.kind,
        run.provider,
        run.model,
        run.tokensIn,
        run.tokensOut,
        run.ms,
        run.outcome,
        run.failure,
        run.steps,
        run.retries,
        run.retryWhy,
      ]
        .map(cell)
        .join(','),
    );
  return [head.join(','), ...lines].join('\n') + '\n';
}
