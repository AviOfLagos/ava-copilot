import { DESKTOP_DIAGNOSTICS_ROUTES, desktopDiagnosticsReplySchema } from '@protocol';
import type { DiagnosticEntry, DiagnosticFinding } from '@protocol';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { callView, Section, Status, useView } from '../ui';
import { findingIssueUrl, kindNext, kindTitle, reportText, seenLine } from './diagnostics-text';

/**
 * Settings › Diagnostics (#177): what failed quietly in Ava Brain (connector tools cut off, a WhatsApp notice not
 * sent, a part that did not start, a stuck task), kinds and names only. Ava Keys' get_status reads the same ring.
 */
export function DiagnosticsSettings() {
  const { loaded, reload } = useView(DESKTOP_DIAGNOSTICS_ROUTES.list, desktopDiagnosticsReplySchema, {
    everyMs: 30_000,
  });
  return (
    <div className="settings-stack">
      <Status loaded={loaded}>
        {reply => (
          <>
            <Findings findings={reply.findings} entries={reply.entries} />
            <Entries entries={reply.entries} reload={reload} />
          </>
        )}
      </Status>
    </div>
  );
}

/** Rules over the run log (#192): slow, failing, retrying. Copy a report, or open a pre-filled issue for one. */
function Findings({ findings, entries }: { findings: DiagnosticFinding[]; entries: DiagnosticEntry[] }) {
  const [copied, setCopied] = useState(false);
  const [version, setVersion] = useState('unknown');
  useEffect(() => {
    void window.ava
      .update()
      .then(view => setVersion(view.version))
      .catch(() => undefined);
  }, []);
  const copy = async () => {
    await navigator.clipboard.writeText(reportText(findings, entries, version)).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <Section
      title="What Ava noticed"
      hint="Checked from the run log on this Mac: times, counts and error codes, never what was asked or answered.">
      {findings.length ? (
        <ul className="diagnostics-list">
          {findings.map(finding => (
            <li key={finding.id}>
              <div className="work-title">{finding.title}</div>
              <div className="muted">{finding.evidence}</div>
              <div className="muted">{finding.fix}</div>
              <button
                type="button"
                className="ghost"
                onClick={() => window.open(findingIssueUrl(finding, version), '_blank')}>
                Open an issue
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">Nothing slow, failing or retrying in the last day.</p>
      )}
      <p>
        <button type="button" className="ghost" onClick={() => void copy()}>
          {copied ? 'Copied' : 'Copy report'}
        </button>
      </p>
    </Section>
  );
}

function Entries({ entries, reload }: { entries: DiagnosticEntry[]; reload: () => void }) {
  const [note, setNote] = useState<string | null>(null);
  const dismiss = async (entry: DiagnosticEntry) => {
    try {
      await callView(
        DESKTOP_DIAGNOSTICS_ROUTES.dismiss,
        { kind: entry.kind, name: entry.name },
        z.object({ ok: z.literal(true) }),
      );
      setNote(null);
      reload();
    } catch (error) {
      setNote((error as Error).message);
    }
  };
  return (
    <Section
      title="Diagnostics"
      hint="Things that went wrong without saying so: kept on this Mac as names and counts, never what was said.">
      {note ? <div className="note note-error">{note}</div> : null}
      {entries.length ? (
        <ul className="diagnostics-list">
          {entries.map(entry => (
            <li key={`${entry.kind}:${entry.name}`}>
              <div className="work-title">
                {kindTitle(entry.kind)}: {entry.name}
              </div>
              <div className="muted">
                {seenLine(entry)}
                {entry.detail ? ` · ${entry.detail}` : ''}
              </div>
              <div className="muted">{kindNext(entry.kind)}</div>
              {entry.kind === 'job_stuck' ? null : (
                <button type="button" className="ghost" onClick={() => void dismiss(entry)}>
                  Dismiss
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">Nothing has failed quietly. Anything that does shows here.</p>
      )}
    </Section>
  );
}
