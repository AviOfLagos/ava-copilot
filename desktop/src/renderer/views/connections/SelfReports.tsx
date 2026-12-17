import { DESKTOP_REPORTS_ROUTES, desktopReportsReplySchema } from '@protocol';
import type { DesktopReportsReply } from '@protocol';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { callView, Row, Section, Status, useView } from '../ui';

type Note = { tone: 'ok' | 'error'; text: string } | null;

const OUTCOME_WORDS: Record<string, string> = {
  opened: 'New issue',
  commented: 'Added to an issue',
  held: 'Kept on this Mac (limit)',
  noted: 'Kept on this Mac (not connected)',
  refused: 'Not filed',
  failed: 'Could not file',
};

/**
 * GitHub for reports (docs/self-reports.md): Ava's own token, so she can file problems with herself in her repo and
 * raise the ones people keep hitting. The token goes into the Keychain through Ava Brain and never comes back here.
 */
export function SelfReports({ active }: { active: boolean }) {
  const { loaded, reload } = useView(DESKTOP_REPORTS_ROUTES.status, desktopReportsReplySchema, {
    active,
    everyMs: 10_000,
  });
  const [note, setNote] = useState<Note>(null);
  const [token, setToken] = useState('');

  const send = async (path: string, body: unknown, done: string) => {
    setNote(null);
    try {
      await callView(path, body, desktopReportsReplySchema);
      setNote({ tone: 'ok', text: done });
      setToken('');
    } catch (error) {
      setNote({ tone: 'error', text: (error as Error).message });
    } finally {
      reload();
    }
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (token.trim()) void send(DESKTOP_REPORTS_ROUTES.token, { token: token.trim() }, 'Connected.');
  };

  return (
    <Section
      title="Reports to Ava’s team"
      hint="Ava files problems with herself and requests in her own repo, without names or numbers, and tells you on WhatsApp.">
      {note ? <div className={`note note-${note.tone}`}>{note.text}</div> : null}
      <Status loaded={loaded}>
        {(reply: DesktopReportsReply) => (
          <>
            {reply.connected ? (
              <Row label="GitHub for reports" hint={`Connected to ${reply.repo}`}>
                <button
                  type="button"
                  className="ghost"
                  onClick={() => void send(DESKTOP_REPORTS_ROUTES.token, { token: null }, 'Disconnected.')}>
                  Disconnect
                </button>
              </Row>
            ) : (
              <form onSubmit={save}>
                <Row
                  label="Connect GitHub for reports"
                  hint={`A fine-grained token for ${reply.repo} only, with Issues: read and write. Until then Ava notes reports here and tells you.`}>
                  <input
                    type="password"
                    aria-label="GitHub token for reports"
                    placeholder="github_pat_…"
                    autoComplete="off"
                    value={token}
                    onChange={event => setToken(event.target.value)}
                  />
                  <button type="submit" className="primary" disabled={!token.trim()}>
                    Connect
                  </button>
                </Row>
              </form>
            )}
            {reply.alerts.length ? (
              <div className="note note-hold">
                {reply.alerts.slice(0, 5).map(alert => (
                  <div key={`${alert.at}-${alert.text.slice(0, 20)}`}>{alert.text}</div>
                ))}
                <button
                  type="button"
                  className="ghost"
                  onClick={() => void send(DESKTOP_REPORTS_ROUTES.dismiss, {}, 'Cleared.')}>
                  Clear
                </button>
              </div>
            ) : null}
            {reply.recent.map(entry => (
              <Row
                key={`${entry.at}-${entry.outcome}`}
                label={entry.title ?? OUTCOME_WORDS[entry.outcome] ?? entry.outcome}
                hint={`${OUTCOME_WORDS[entry.outcome] ?? entry.outcome} · ${new Date(entry.at).toLocaleString()}`}>
                {entry.url && entry.issue ? (
                  <a href={entry.url} target="_blank" rel="noreferrer noopener">
                    #{entry.issue}
                  </a>
                ) : null}
              </Row>
            ))}
          </>
        )}
      </Status>
    </Section>
  );
}
