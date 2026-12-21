import type { ConnectionHealth, DiagnosticEntry, DiagnosticFinding, FailureKind, RunLogEntry } from '@protocol';
import type { VoiceLine } from './voice-trace';

/**
 * Self-diagnosis, code first (#192): rules over the local run log (#179) that say when Ava's model calls are failing,
 * slow or retrying. No model is asked: each rule is a threshold on counts and times. A finding says what was measured
 * and what to try, never what was asked or answered, so it can be copied or filed as an issue as it is.
 */

// The window a rule looks at, and the least it needs to say anything
export const FINDINGS_WINDOW_MS = 24 * 60 * 60_000;
export const FAILING_MIN = 3;
export const SLOW_MIN_RUNS = 5;
export const SLOW_MEDIAN_MS = 45_000;
export const RETRYING_MIN_RUNS = 5;
export const RETRYING_SHARE = 0.3;
// Her voice: enough sentences to judge, and the speed under which speech comes slower than it plays
export const VOICE_MIN_LINES = 5;
export const VOICE_SLOW_SPEED = 1;
export const VOICE_FAILING_MIN = 3;
// A part of Ava Brain that failed to start this many times
export const START_FAILING_MIN = 3;

const FAILURE_FIX: Partial<Record<FailureKind, string>> = {
  key: 'The key was refused: check it in Models, or paste a new one.',
  quota: 'The account is out of credit or over its limit: top it up, or pick another model in Models.',
  'no-model': 'No model is set, or the one set is gone: pick one in Models.',
  'not-found': 'The model name is not one the provider has: pick another in Models.',
  unreachable: 'The provider could not be reached: check the internet connection, or the local model server.',
  'rate-limit': 'The provider is limiting how fast Ava can ask: wait, or use a model with a higher limit.',
  busy: 'The provider is overloaded: wait, or pick another model for now.',
  timeout: 'Calls take too long and are given up: try a faster model.',
  'too-long': 'What Ava sends is too long for the model: start a new chat, or pick a model with a larger context.',
};

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const seconds = (ms: number) => `${Math.round(ms / 1000)} s`;
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** The findings the run log supports now, most serious first. Pure. */
export function findRunProblems(runs: readonly RunLogEntry[], now: number): DiagnosticFinding[] {
  // His answers and tasks; a background helper (a name guess, a summary) failing is not his problem to see
  const recent = runs.filter(run => now - run.at <= FINDINGS_WINDOW_MS && run.kind !== 'helper');
  const findings: DiagnosticFinding[] = [];

  // Failing the same way, again and again
  const failed = new Map<string, RunLogEntry[]>();
  for (const run of recent) {
    if (run.outcome !== 'failed') continue;
    const key = run.failure ?? 'unknown';
    failed.set(key, [...(failed.get(key) ?? []), run]);
  }
  for (const [failure, list] of [...failed].sort((a, b) => b[1].length - a[1].length)) {
    if (list.length < FAILING_MIN) continue;
    const models = [...new Set(list.map(run => clip(`${run.provider}/${run.model}`, 40)))].slice(0, 3).join(', ');
    findings.push({
      id: `runs-failing-${failure}`,
      title: `Model calls keep failing (${failure})`,
      evidence: clip(
        `${list.length} of ${recent.length} runs in the last day failed with "${failure}" (${models}).`,
        400,
      ),
      fix: FAILURE_FIX[failure as FailureKind] ?? 'Open Settings › Runs to see when it started, then check Models.',
    });
  }

  // Slow answers: the time a chat or WhatsApp answer took, in the middle of the range. Only answers with no tool step:
  // a run's time includes browsing and waiting for his click, which no model change speeds up
  const answered = recent.filter(
    run => (run.kind === 'chat' || run.kind === 'whatsapp') && run.outcome === 'done' && run.steps <= 1,
  );
  if (answered.length >= SLOW_MIN_RUNS) {
    const middle = median(answered.map(run => run.ms));
    if (middle > SLOW_MEDIAN_MS) {
      findings.push({
        id: 'runs-slow',
        title: 'Answers are slow',
        evidence: `Half of the last day's ${answered.length} answers took longer than ${seconds(middle)} (the line is ${seconds(SLOW_MEDIAN_MS)}).`,
        fix: 'Try a faster model in Models, or start a new chat: a long one makes every answer slower.',
      });
    }
  }

  // Asking again inside runs: the provider is busy or limiting
  if (recent.length >= RETRYING_MIN_RUNS) {
    const retried = recent.filter(run => run.retries > 0);
    if (retried.length / recent.length >= RETRYING_SHARE) {
      const why = clip(
        [...new Set(retried.map(run => run.retryWhy).filter(Boolean))].join(', ') || 'no reason kept',
        60,
      );
      findings.push({
        id: 'runs-retrying',
        title: 'The provider often has to be asked twice',
        evidence: `${retried.length} of ${recent.length} runs in the last day were tried again (${why}).`,
        fix: 'Answers still come, more slowly. If it lasts, pick another model or provider in Models.',
      });
    }
  }
  return findings.slice(0, 20);
}

const minutes = (ms: number) => `${Math.max(1, Math.round(ms / 60_000))} min`;

/**
 * Her voice on this Mac (#192), from the voice trace: speech made slower than it plays (every full stop becomes a
 * pause), or sentences that fail. Sizes and times only. Pure.
 */
export function findVoiceProblems(lines: readonly VoiceLine[], now: number): DiagnosticFinding[] {
  const recent = lines.filter(line => now - line.at <= FINDINGS_WINDOW_MS);
  const findings: DiagnosticFinding[] = [];
  const done = recent.filter(line => line.outcome === 'done' && line.workMs > 0);
  if (done.length >= VOICE_MIN_LINES) {
    const speed = median(done.map(line => line.audioMs / line.workMs));
    if (speed < VOICE_SLOW_SPEED) {
      const slowest = Math.max(...done.map(line => line.workMs));
      findings.push({
        id: 'voice-slow',
        title: 'Her voice makes speech slower than it plays',
        evidence: `Over ${done.length} sentences in the last day, a second of speech took ${(1 / speed).toFixed(1)} s to make (speed ${speed.toFixed(2)}, the line is ${VOICE_SLOW_SPEED}); the slowest took ${seconds(slowest)}.`,
        fix: 'Close heavy apps while she speaks, or pick the system voice in Settings › Voice.',
      });
    }
  }
  const failed = recent.filter(line => line.outcome !== 'done');
  if (failed.length >= VOICE_FAILING_MIN) {
    const timeouts = failed.filter(line => line.outcome === 'timeout').length;
    findings.push({
      id: 'voice-failing',
      title: 'Her voice keeps failing to say sentences',
      evidence: `${failed.length} of ${recent.length} sentences in the last day failed (${timeouts} took too long).`,
      fix: 'Download her voice again in Settings › Voice, or pick the system voice for now.',
    });
  }
  return findings;
}

/**
 * Connections and the parts behind them (#192): one that worked and has stopped, from the health check (#12), and a
 * part of Ava Brain that keeps failing to start, from the ring (#177). Ids and names Ava chose, never the line a
 * connection's own words went into. Pure.
 */
export function findConnectionProblems(
  health: { at: number; items: readonly ConnectionHealth[] } | null,
  ring: readonly DiagnosticEntry[],
  now: number,
): DiagnosticFinding[] {
  const findings: DiagnosticFinding[] = [];
  for (const item of health?.items ?? []) {
    if (item.state !== 'attention' || item.okAt === null) continue;
    findings.push({
      id: `connection-down-${item.id}`,
      title: `A connection stopped working (${item.id})`,
      evidence: `It last worked ${minutes(now - item.okAt)} ago and the check ${minutes(now - health!.at)} ago still failed.`,
      fix: 'Open Settings › Connections: the connection says what it needs.',
    });
  }
  for (const entry of ring) {
    if (entry.kind !== 'start_failed' || entry.count < START_FAILING_MIN) continue;
    if (now - entry.lastAt > FINDINGS_WINDOW_MS) continue;
    const part = entry.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40);
    findings.push({
      id: `start-failing-${part}`,
      title: `A part of Ava Brain keeps failing to start (${clip(entry.name, 40)})`,
      evidence: `It failed to start ${entry.count} times, the last ${minutes(now - entry.lastAt)} ago.`,
      fix: 'Quit and reopen Ava. If it keeps happening, Help shows what is not working.',
    });
  }
  return findings;
}

/**
 * Stuck runs (#192): tasks still running long after their turn's limit, from `stuckJobs`. Counted, never named: a
 * task's id says nothing to an issue reader. Pure.
 */
export function findStuckProblems(stuck: readonly DiagnosticEntry[], now: number): DiagnosticFinding[] {
  const jobs = stuck.filter(entry => entry.kind === 'job_stuck');
  if (!jobs.length) return [];
  const longest = Math.max(...jobs.map(entry => now - entry.firstAt));
  return [
    {
      id: 'runs-stuck',
      title: 'A task is stuck',
      evidence: `${jobs.length} task${jobs.length === 1 ? ' is' : 's are'} still running, the longest for ${minutes(longest)}; a turn ends by 12 min.`,
      fix: 'Open Tasks and stop it, then run it again.',
    },
  ];
}
