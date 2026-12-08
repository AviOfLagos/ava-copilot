import { DESKTOP_DIAGNOSTICS_ROUTES, desktopDiagnosticsReplySchema } from '@protocol';
import type { DiagnosticEntry } from '@protocol';
import { useState } from 'react';
import { z } from 'zod';
import { callView, Section, Status, useView } from '../ui';
import { kindNext, kindTitle, seenLine } from './diagnostics-text';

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
      <Status loaded={loaded}>{reply => <Entries entries={reply.entries} reload={reload} />}</Status>
    </div>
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
