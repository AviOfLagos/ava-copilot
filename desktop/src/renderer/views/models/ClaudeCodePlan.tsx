import { DESKTOP_CLAUDE_CODE_ROUTES, modelStatusReplySchema } from '@protocol';
import type { ClaudeCodeModelName } from '@protocol';
import { useState } from 'react';
import { requestId } from '../../chat/useChats';
import { callView, Row, Section, useView } from '../ui';
import {
  CLAUDE_CODE_PERSONAL,
  CLAUDE_CODE_WORDS_ONLY,
  claudeCodeFix,
  claudeCodeLimitLine,
  claudeCodeLine,
  claudeCodeModelWord,
} from './claude-code-text';

/**
 * "Your Claude Code plan" in Settings › Models (docs/claude-code-model.md): whether the `claude` CLI is here and
 * signed in, a one-click "Use my Claude Code plan" with Sonnet or Opus, and the one Terminal line he needs if any.
 */
export function ClaudeCodePlan({ active }: { active: boolean }) {
  const { loaded, reload } = useView(DESKTOP_CLAUDE_CODE_ROUTES.read, modelStatusReplySchema, {
    active,
    body: { fresh: true },
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const set = async (use: ClaudeCodeModelName | null) => {
    setBusy(true);
    setError(null);
    try {
      await callView(DESKTOP_CLAUDE_CODE_ROUTES.set, { requestId: requestId(), use }, modelStatusReplySchema);
    } catch (failure) {
      setError((failure as Error).message);
    }
    setBusy(false);
    reload();
  };

  const status = loaded.state === 'ok' ? loaded.data.claudeCode : undefined;
  const fix = status ? claudeCodeFix(status) : null;
  const limit = status ? claudeCodeLimitLine(status, Date.now()) : null;
  return (
    <Section title="Your Claude Code plan" hint={CLAUDE_CODE_PERSONAL}>
      {loaded.state === 'error' ? <div className="note note-error">{loaded.message}</div> : null}
      {error ? <div className="note note-error">{error}</div> : null}
      {limit ? <div className="note note-hold">{limit}</div> : null}
      <Row
        label={status ? claudeCodeLine(status) : 'Looking for Claude Code on this Mac…'}
        hint={CLAUDE_CODE_WORDS_ONLY}>
        <button type="button" className="ghost" disabled={busy} onClick={reload}>
          Check again
        </button>
      </Row>
      {fix ? (
        <div className="claude-code-fix">
          <p>{fix.say}</p>
          <div className="claude-code-line">
            <code>{fix.line}</code>
            <button
              type="button"
              className="ghost"
              onClick={() =>
                void navigator.clipboard.writeText(fix.line).then(
                  () => setCopied(true),
                  () => setCopied(false),
                )
              }>
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      ) : null}
      {status?.state === 'ready' && !status.on ? (
        <Row label="Use it for Ava’s chats" hint="Sonnet is quick for everyday chat; Opus is the strongest.">
          <button type="button" className="primary" disabled={busy} onClick={() => void set('sonnet')}>
            Use my Claude Code plan
          </button>
          <button type="button" className="ghost" disabled={busy} onClick={() => void set('opus')}>
            Use it with Opus
          </button>
        </Row>
      ) : null}
      {status?.on ? (
        <Row
          label={`On: Ava’s chats answer with ${claudeCodeModelWord(status.model)} from your plan.`}
          hint="A chat can still pick another model from its menu.">
          <select
            aria-label="Claude Code model"
            value={status.model}
            disabled={busy}
            onChange={event => void set(event.target.value as ClaudeCodeModelName)}>
            <option value="sonnet">Sonnet</option>
            <option value="opus">Opus</option>
          </select>
          <button type="button" className="ghost" disabled={busy} onClick={() => void set(null)}>
            Stop using it
          </button>
        </Row>
      ) : null}
    </Section>
  );
}
