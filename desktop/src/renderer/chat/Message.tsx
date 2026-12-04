import { GitBranch, Pencil, RotateCcw, Square, Volume2, VolumeOff } from 'lucide-react';
import { useState } from 'react';
import { Icon } from '../icons';
import type { ChatLive, ChatToolStep } from '@protocol';
import type { ChatLine } from '../chat';
import type { VoiceOut } from '../voice/useVoiceOut';
import { sizeLabel } from './attachments';
import { CopyButton, Markdown } from './markdown';

/**
 * One line of the chat (docs/desktop-chat-parity.md): his words (edit and send again), Ava's answer as Markdown with
 * its tool steps folded above it (copy, read aloud, ask again), and the window's notes. The turn that is running shows
 * its words and tool steps as they come.
 */

const TOOL_LABELS: Record<string, string> = {
  current_time: 'Checked the time',
  remember: 'Kept a note',
  recall: 'Looked in her notes',
  forget: 'Removed a note',
  read_web_page: 'Read a web page',
  use_browser: 'Used your browser',
  search_knowledge: 'Searched your knowledge',
  find_people: 'Looked up people',
  list_tasks: 'Read your tasks',
  add_task: 'Added a task',
  read_inbox: 'Read your Inbox',
  send_whatsapp: 'Sent a WhatsApp message',
  find_contact: 'Looked up a WhatsApp contact',
  set_task_status: 'Changed a task',
  use_connector: 'Used a connector',
};

export const toolLabel = (name: string) =>
  TOOL_LABELS[name] ?? name.replace(/[_-]+/g, ' ').replace(/^./, letter => letter.toUpperCase());

function Step({ step, running }: { step: ChatToolStep; running?: boolean }) {
  return (
    <details className={`tool-step${step.ok ? '' : ' tool-step-failed'}`}>
      <summary>
        <span className={`tool-dot${running ? ' tool-dot-running' : ''}`} aria-hidden />
        {toolLabel(step.name)}
        {running ? <span className="muted"> · working…</span> : step.ok ? null : <span> · failed</span>}
      </summary>
      <div className="tool-io">
        <div className="muted">Asked with</div>
        <pre>{step.input || '{}'}</pre>
        {running ? null : (
          <>
            <div className="muted">{step.ok ? 'Got back' : 'What went wrong'}</div>
            <pre>{step.output || '(nothing)'}</pre>
          </>
        )}
      </div>
    </details>
  );
}

export function ToolSteps({ steps }: { steps: ChatToolStep[] }) {
  if (!steps.length) return null;
  if (steps.length === 1) return <Step step={steps[0]} />;
  const failed = steps.filter(step => !step.ok).length;
  return (
    <details className="tool-steps">
      <summary className="muted">
        {steps.length === 1 ? toolLabel(steps[0].name) : `Used ${steps.length} tools`}
        {failed ? ` · ${failed} failed` : ''}
      </summary>
      {steps.map(step => (
        <Step key={step.id} step={step} />
      ))}
    </details>
  );
}

const PHASE: Record<ChatLive['phase'], string> = {
  thinking: 'Ava is thinking…',
  compacting: 'Summarising older messages so this chat fits…',
  answering: 'Ava is answering…',
};

/** The turn that is running: words and tool steps in the order they came, and Stop. */
export function LiveTurn({
  live,
  waiting = false,
  onStop,
}: {
  live: ChatLive | null;
  // A card below asks for his OK: the turn is paused on him, not working
  waiting?: boolean;
  onStop: () => void;
}) {
  const parts = live?.parts ?? [];
  return (
    <div className="bubble bubble-ava bubble-live" aria-busy>
      {parts.map((part, index) =>
        part.kind === 'text' ? (
          <Markdown key={index} text={part.text} />
        ) : (
          <Step key={part.id} step={part} running={part.running} />
        ),
      )}
      <div className="live-foot">
        <span className={waiting ? 'muted' : 'muted working-dots'}>
          {waiting ? 'Waiting for your OK below' : PHASE[live?.phase ?? 'thinking']}
        </span>
        <button type="button" className="ghost small" onClick={onStop} title="Stop (Escape)">
          <Icon icon={Square} size={14} />
          Stop
        </button>
      </div>
    </div>
  );
}

export function Message({
  line,
  speakKey,
  voice,
  busy,
  canAskAgain,
  onEdit,
  onAskAgain,
  onBranch,
  onRetry,
}: {
  line: ChatLine;
  speakKey: string;
  voice: VoiceOut;
  // A turn is running: nothing is edited or asked again until it ends
  busy: boolean;
  canAskAgain: boolean;
  onEdit: (line: ChatLine & { role: 'you' }, text: string) => void;
  onAskAgain: (line: ChatLine) => void;
  // A new chat with everything up to this answer (Claude Code's fork); absent where it cannot branch
  onBranch?: (line: ChatLine) => void;
  onRetry: (line: ChatLine & { role: 'you' }) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [words, setWords] = useState(line.text);
  if (line.role === 'note') {
    return (
      <div
        className={`note note-${line.tone}${line.id === 'summary' ? ' note-summary' : ''}`}
        role={line.tone === 'error' ? 'alert' : undefined}>
        {line.text}
      </div>
    );
  }
  if (line.role === 'you') {
    if (editing) {
      return (
        <form
          className="bubble bubble-you bubble-editing"
          onSubmit={event => {
            event.preventDefault();
            if (!words.trim()) return;
            setEditing(false);
            onEdit(line, words.trim());
          }}>
          <textarea
            aria-label="Edit your message"
            value={words}
            ref={focusOnce}
            rows={Math.min(10, Math.max(2, words.split('\n').length))}
            onChange={event => setWords(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                setEditing(false);
                setWords(line.text);
              }
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <p className="muted small-print">Sending this removes Ava’s answers after it and asks again.</p>
          <div className="bubble-actions">
            <button type="button" className="ghost small" onClick={() => setEditing(false)}>
              Cancel
            </button>
            <button type="submit" className="primary small" disabled={!words.trim()}>
              Send
            </button>
          </div>
        </form>
      );
    }
    return (
      <div className="bubble bubble-you">
        {line.attachments?.length ? (
          <div className="attach-row">
            {line.attachments.map(file => (
              <span key={file.name} className="attach-chip">
                {file.kind === 'image' ? '🖼' : '📄'} {file.name} <span className="muted">{sizeLabel(file.size)}</span>
              </span>
            ))}
          </div>
        ) : null}
        <div className="bubble-text">{line.text}</div>
        {line.failed ? (
          <div className="bubble-failed">
            Not sent: {line.failed}{' '}
            <button type="button" className="ghost small" onClick={() => onRetry(line)}>
              Try again
            </button>
          </div>
        ) : null}
        <div className="bubble-actions bubble-hover">
          <CopyButton text={line.text} />
          {line.mid !== undefined && !busy ? (
            <button
              type="button"
              className="ghost small"
              onClick={() => {
                setWords(line.text);
                setEditing(true);
              }}>
              <Icon icon={Pencil} size={14} />
              Edit
            </button>
          ) : null}
        </div>
      </div>
    );
  }
  const reading = voice.state.lineId === speakKey;
  return (
    <div className="bubble bubble-ava">
      {line.tools?.length ? <ToolSteps steps={line.tools} /> : null}
      <Markdown text={line.text} />
      <div className="bubble-actions bubble-hover">
        <CopyButton text={line.text} />
        <button
          type="button"
          className="ghost small"
          onClick={() => (reading ? voice.stop() : voice.speak(speakKey, line.text))}>
          <Icon icon={reading ? VolumeOff : Volume2} size={14} />
          {reading ? 'Stop reading' : 'Read aloud'}
        </button>
        {canAskAgain && !busy ? (
          <button
            type="button"
            className="ghost small"
            onClick={() => onAskAgain(line)}
            title="Ask again for a new answer">
            <Icon icon={RotateCcw} size={14} />
            Ask again
          </button>
        ) : null}
        {onBranch && line.mid !== undefined && !busy ? (
          <button
            type="button"
            className="ghost small"
            onClick={() => onBranch(line)}
            title="A new chat with everything up to here; this chat stays as it is">
            <Icon icon={GitBranch} size={14} />
            Branch
          </button>
        ) : null}
      </div>
    </div>
  );
}

// Focus the box he just opened (a rename or an edit), once
const focusOnce = (element: HTMLInputElement | HTMLTextAreaElement | null) => element?.focus();
