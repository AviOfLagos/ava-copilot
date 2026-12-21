import {
  DESKTOP_DIAGNOSTICS_ROUTES,
  desktopDiagnosticsAnalyseReplySchema,
  desktopDiagnosticsReplySchema,
  FINDING_REPEAT_MIN,
} from '@protocol';
import type { DiagnosticEntry, FindingReviewItem, FindingState } from '@protocol';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { callView, Section, Status, useView } from '../ui';
import {
  findingIssueUrl,
  findingSeenLine,
  kindNext,
  kindTitle,
  reportText,
  reviewLine,
  seenLine,
} from './diagnostics-text';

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
            <Findings
              findings={reply.findings}
              entries={reply.entries}
              filesItself={reply.filesItself}
              reload={reload}
            />
            <Review items={reply.review} />
            <Entries entries={reply.entries} reload={reload} />
          </>
        )}
      </Status>
    </div>
  );
}

/**
 * Rules over every area (#192): runs, her voice, connections, stuck tasks. Each finding says how often it was seen;
 * one that keeps coming back can be read by his own model on his click, and is filed once (by Ava herself where her
 * GitHub token is connected, otherwise from a pre-filled page he sends).
 */
function Findings({
  findings,
  entries,
  filesItself,
  reload,
}: {
  findings: FindingState[];
  entries: DiagnosticEntry[];
  filesItself: boolean;
  reload: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [version, setVersion] = useState('unknown');
  const [asking, setAsking] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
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
  const analyse = async (id: string) => {
    setAsking(id);
    setNote(null);
    try {
      await callView(DESKTOP_DIAGNOSTICS_ROUTES.analyse, { id }, desktopDiagnosticsAnalyseReplySchema);
      reload();
    } catch (error) {
      setNote((error as Error).message);
    } finally {
      setAsking(null);
    }
  };
  return (
    <Section
      title="What Ava noticed"
      hint="Checked on this Mac from times, counts and error codes, never what was asked, said or answered.">
      {note ? <div className="note note-error">{note}</div> : null}
      {findings.length ? (
        <ul className="diagnostics-list">
          {findings.map(finding => {
            const seen = findingSeenLine(finding);
            const repeats = finding.seen >= FINDING_REPEAT_MIN;
            return (
              <li key={finding.id}>
                <div className="work-title">{finding.title}</div>
                <div className="muted">{finding.evidence}</div>
                <div className="muted">{finding.fix}</div>
                {seen ? <div className="muted">{seen}</div> : null}
                {finding.analysis ? (
                  <div className="muted">
                    <strong>Your model’s reading</strong> (a guess to check): {finding.analysis.text}
                  </div>
                ) : null}
                <p>
                  {repeats ? (
                    <button
                      type="button"
                      className="ghost"
                      disabled={asking !== null}
                      onClick={() => void analyse(finding.id)}>
                      {asking === finding.id
                        ? 'Asking your model…'
                        : finding.analysis
                          ? 'Ask your model again'
                          : 'Ask your model why'}
                    </button>
                  ) : null}
                  {finding.issue ? (
                    <button type="button" className="ghost" onClick={() => window.open(finding.issue!.url, '_blank')}>
                      Filed as #{finding.issue.number}
                    </button>
                  ) : filesItself ? null : (
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => window.open(findingIssueUrl(finding, version), '_blank')}>
                      Open an issue
                    </button>
                  )}
                </p>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted">Nothing slow, stuck, failing or retrying in the last day.</p>
      )}
      <p className="muted">
        {filesItself
          ? `Ava files a finding seen ${FINDING_REPEAT_MIN} times as an issue herself, once. Your model is asked only when you click.`
          : `Your model is asked only when you click, and sees only this report.`}
      </p>
      <p>
        <button type="button" onClick={() => void copy()}>
          {copied ? 'Copied' : 'Copy report'}
        </button>
      </p>
    </Section>
  );
}

/** The weekly review (#192): every self-report issue filed from here, and how often it fired this week. */
function Review({ items }: { items: FindingReviewItem[] }) {
  if (!items.length) return null;
  return (
    <Section
      title="Filed this way"
      hint="Each self-report issue, and how often its finding fired in the last seven days.">
      <ul className="diagnostics-list">
        {items.map(item => (
          <li key={item.id}>
            <div className="work-title">{item.title}</div>
            <div className="muted">{reviewLine(item)}</div>
            <button type="button" className="ghost" onClick={() => window.open(item.issue.url, '_blank')}>
              Open #{item.issue.number}
            </button>
          </li>
        ))}
      </ul>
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
