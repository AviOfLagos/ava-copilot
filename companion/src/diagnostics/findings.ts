import type { DiagnosticFinding, FailureKind, RunLogEntry } from '@protocol';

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
