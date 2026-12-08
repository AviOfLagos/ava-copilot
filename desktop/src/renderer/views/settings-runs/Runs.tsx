import { DESKTOP_RUNS_ROUTES, desktopRunsReplySchema } from '@protocol';
import type { DesktopRunsReply } from '@protocol';
import { Section, Status, useView } from '../ui';
import { count, duration, kindLabel, outcomeLine, runsCsv } from './runs-text';

/**
 * Settings › Runs (#179): every model run on this Mac, kept here and nowhere else. Model, tokens, time, outcome and
 * why it was tried again, never what was said. To read when a run was slow or costly, or to export it.
 */
export function RunsSettings() {
  const { loaded, reload } = useView(DESKTOP_RUNS_ROUTES.list, desktopRunsReplySchema, { body: { limit: 200 } });
  return (
    <div className="settings-stack">
      <Status loaded={loaded}>{reply => <RunList reply={reply} reload={reload} />}</Status>
    </div>
  );
}

function exportCsv(reply: DesktopRunsReply) {
  const url = URL.createObjectURL(new Blob([runsCsv(reply.runs)], { type: 'text/csv' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `ava-runs-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function RunList({ reply, reload }: { reply: DesktopRunsReply; reload: () => void }) {
  const { totals } = reply;
  const since = totals.since ? new Date(totals.since).toLocaleDateString(undefined, { dateStyle: 'medium' }) : null;
  return (
    <Section
      title="Runs"
      hint="Each time Ava used her model on this Mac: which model, tokens, time and how it ended. Kept here only, for 90 days, and never what was said.">
      <p className="muted">
        {totals.runs
          ? `${totals.runs} runs${since ? ` since ${since}` : ''}: ${totals.failed} failed, ${count(totals.tokensIn)} tokens in, ${count(totals.tokensOut)} out.`
          : 'No runs yet. Ask Ava something and it shows here.'}
      </p>
      <div className="runs-actions">
        <button type="button" className="ghost" onClick={reload}>
          Refresh
        </button>
        <button type="button" className="ghost" disabled={!reply.runs.length} onClick={() => exportCsv(reply)}>
          Export CSV
        </button>
      </div>
      {reply.runs.length ? (
        <table className="runs-table">
          <thead>
            <tr>
              <th scope="col">When</th>
              <th scope="col">Kind</th>
              <th scope="col">Model</th>
              <th scope="col">Tokens in / out</th>
              <th scope="col">Time</th>
              <th scope="col">Steps</th>
              <th scope="col">Outcome</th>
            </tr>
          </thead>
          <tbody>
            {reply.runs.map(run => (
              <tr key={run.id} className={run.outcome === 'failed' ? 'run-failed' : undefined}>
                <td>{new Date(run.at).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}</td>
                <td>{kindLabel(run.kind)}</td>
                <td title={run.provider}>{run.model}</td>
                <td>
                  {count(run.tokensIn)} / {count(run.tokensOut)}
                </td>
                <td>{duration(run.ms)}</td>
                <td>{run.steps}</td>
                <td>{outcomeLine(run)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </Section>
  );
}
