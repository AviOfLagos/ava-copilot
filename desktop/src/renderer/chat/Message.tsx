import { AudioLines, GitBranch, Pencil, RotateCcw, Square, Volume2, VolumeOff } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Icon } from '../icons';
import type { ChatLive, ChatToolStep } from '@protocol';
import type { ChatLine } from '../chat';
import type { VoiceOut } from '../voice/useVoiceOut';
import { sizeLabel } from './attachments';
import { CopyButton, Markdown } from './markdown';
import { retryLine } from './retry-text';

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

/**
 * One action under a message, outside its box: a round icon button whose name is its tooltip and what a screen reader
 * says. The row shows on hover and on keyboard focus, and always under the latest answer.
 */
function Act({
  icon,
  label,
  onClick,
  pressed,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  pressed?: boolean;
}) {
  return (
    <button type="button" className="act" aria-label={label} aria-pressed={pressed} data-tip={label} onClick={onClick}>
      <Icon icon={icon} size={15} />
    </button>
  );
}

/** Ava's face beside her words: the same orb as in the sidebar. */
export function AvaMark({ busy = false }: { busy?: boolean }) {
  return <span className={busy ? 'orb msg-mark orb-busy' : 'orb msg-mark'} aria-hidden />;
}

function Step({ step, running }: { step: ChatToolStep; running?: boolean }) {
  return (
    <details className={`tool-step${step.ok ? '' : ' tool-step-failed'}`}>
      <summary>
        <span className={`tool-dot${running ? ' tool-dot-running' : ''}`} aria-hidden />
        {toolLabel(step.name)}
        {running ? <span className="muted"> · working…</span> : step.ok ? null : <span> · failed</span>}
        {step.auto ? (
          <span className="step-auto" title="Auto is on in this chat, so Ava did this without asking">
            {' · went ahead (Auto)'}
          </span>
        ) : null}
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
  const retry = live?.retry ?? null;
  // The countdown moves each half second while a retry waits
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!retry) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [retry]);
  return (
    <div className="msg msg-ava msg-live" aria-busy>
      <AvaMark busy={!waiting} />
      <div className="msg-body">
        <div className="bubble bubble-ava bubble-live">
          {parts.map((part, index) =>
            part.kind === 'text' ? (
              <Markdown key={index} text={part.text} />
            ) : (
              <Step key={part.id} step={part} running={part.running} />
            ),
          )}
          <div className="live-foot">
            {retry && !waiting ? (
              <span className="live-phase live-retry" role="status">
                {retryLine(retry, now)}
              </span>
            ) : (
              <span className={waiting ? 'live-phase live-phase-hold' : 'live-phase working-dots'}>
                {waiting ? 'Waiting for your OK below' : PHASE[live?.phase ?? 'thinking']}
              </span>
            )}
            <button type="button" className="ghost small" onClick={onStop} title="Stop (Escape)">
              <Icon icon={Square} size={13} />
              Stop
            </button>
          </div>
        </div>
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
  latest = false,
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
  // The newest answer keeps its actions in sight, so he finds them without hovering
  latest?: boolean;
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
        {line.helper !== undefined ? <strong className="note-from">Message from helper “{line.helper}”</strong> : null}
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
      <div className="msg msg-you">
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
          {line.voice ? <SaidAloud /> : null}
          {line.failed ? (
            <div className="bubble-failed">
              Not sent: {line.failed}{' '}
              <button type="button" className="ghost small" onClick={() => onRetry(line)}>
                Try again
              </button>
            </div>
          ) : null}
        </div>
        <div className="msg-actions" role="group" aria-label="Your message">
          <CopyButton text={line.text} className="act" iconOnly />
          {line.mid !== undefined && !busy ? (
            <Act
              icon={Pencil}
              label="Edit and send again"
              onClick={() => {
                setWords(line.text);
                setEditing(true);
              }}
            />
          ) : null}
        </div>
      </div>
    );
  }
  const reading = voice.state.lineId === speakKey;
  return (
    <div className="msg msg-ava" data-latest={latest || undefined}>
      <AvaMark />
      <div className="msg-body">
        <div className="bubble bubble-ava">
          {line.tools?.length ? <ToolSteps steps={line.tools} /> : null}
          <Markdown text={line.text} />
          {line.voice ? <SaidAloud /> : null}
        </div>
        <div className="msg-actions" role="group" aria-label="Ava’s answer">
          <CopyButton text={line.text} className="act" iconOnly />
          <Act
            icon={reading ? VolumeOff : Volume2}
            label={reading ? 'Stop reading' : 'Read aloud'}
            pressed={reading}
            onClick={() => (reading ? voice.stop() : voice.speak(speakKey, line.text, { requested: true }))}
          />
          {canAskAgain && !busy ? (
            <Act icon={RotateCcw} label="Ask again for a new answer" onClick={() => onAskAgain(line)} />
          ) : null}
          {onBranch && line.mid !== undefined && !busy ? (
            <Act
              icon={GitBranch}
              label="Branch: a new chat from here (this one stays)"
              onClick={() => onBranch(line)}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Said aloud, written down (#434). */
function SaidAloud() {
  return (
    <span className="said-aloud muted" title="Said aloud, written down">
      <Icon icon={AudioLines} size={12} /> Said aloud
    </span>
  );
}

// Focus the box he just opened (a rename or an edit), once
const focusOnce = (element: HTMLInputElement | HTMLTextAreaElement | null) => element?.focus();
