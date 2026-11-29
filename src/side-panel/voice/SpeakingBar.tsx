import { useEffect, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { Pause, Play, SkipBack, SkipForward, Square, Volume2, X } from 'lucide-react';
import { t } from '@extension/i18n';
import { ttsSpeakingStore } from '@extension/storage';
import { Button } from '../components/ui/button';
import { useAssistantName } from '../hooks/useAssistant';

interface SpeakingBarProps {
  // A voice conversation is on in this panel, and what it is saying right now
  conversation: { speaking: boolean; paused: boolean } | null;
  // A voice conversation is on somewhere: reading aloud waits for it to end
  inConversation: boolean;
  post: (message: Record<string, unknown>) => void;
}

function Control({ label, onClick, disabled, children }: ControlProps) {
  return (
    <Button variant="ghost" size="icon-sm" aria-label={label} title={label} onClick={onClick} disabled={disabled}>
      {children}
    </Button>
  );
}

interface ControlProps {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}

function Bar({ title, detail, children }: { title: string; detail: string; children: ReactNode }) {
  return (
    <div
      role="group"
      aria-label={title}
      data-testid="speaking-bar"
      className="glass mx-2.5 mt-2 flex shrink-0 items-center gap-2 rounded-2xl border py-1 pl-3 pr-1.5">
      <Volume2 className="text-primary size-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p role="status" className="text-[12px] font-medium leading-snug">
          {title}
        </p>
        <p className="text-muted-foreground truncate text-[11.5px] leading-snug" title={detail}>
          {detail}
        </p>
      </div>
      <div className="flex shrink-0 items-center">{children}</div>
    </div>
  );
}

/**
 * Shown only while something is being said or waits paused. For an answer read aloud: back, pause or play, forward,
 * and stop, with the sentence being read. For a voice conversation: pause or play, and stop talking.
 */
export default function SpeakingBar({ conversation, inConversation, post }: SpeakingBarProps) {
  const name = useAssistantName();
  useEffect(() => void ttsSpeakingStore.get(), []);
  const reading = useSyncExternalStore(ttsSpeakingStore.subscribe, ttsSpeakingStore.getSnapshot)?.reading;

  if (conversation && (conversation.speaking || conversation.paused)) {
    const { paused } = conversation;
    const control = (action: 'pause' | 'resume' | 'stop') => post({ type: 'voice_speech_control', action });
    return (
      <Bar
        title={paused ? t('speak_bar_paused') : t('speak_bar_talking', [name])}
        detail={paused ? t('speak_bar_notListening', [name]) : t('speak_bar_talkingHint')}>
        {paused ? (
          <Control label={t('speak_bar_play')} onClick={() => control('resume')}>
            <Play className="size-4" />
          </Control>
        ) : (
          <Control label={t('speak_bar_pause')} onClick={() => control('pause')}>
            <Pause className="size-4" />
          </Control>
        )}
        <Control label={t('speak_bar_stopAnswer')} onClick={() => control('stop')}>
          <Square className="size-3.5" />
        </Control>
      </Bar>
    );
  }

  if (!reading) return null;
  const paused = reading.status === 'paused';
  const position = t('speak_bar_position', [String(reading.index + 1), String(reading.sentences.length)]);
  const waits = reading.held ? t('speak_bar_micOn') : inConversation ? t('speak_bar_inConversation') : null;
  return (
    <Bar
      title={`${paused ? t('speak_bar_paused') : t('speak_bar_reading')} · ${position}`}
      detail={(paused && waits) || reading.sentences[reading.index] || ''}>
      <Control label={t('speak_bar_back')} onClick={() => post({ type: 'speak_skip', delta: -1 })}>
        <SkipBack className="size-3.5" />
      </Control>
      {paused ? (
        <Control label={t('speak_bar_play')} onClick={() => post({ type: 'speak_resume' })} disabled={waits !== null}>
          <Play className="size-4" />
        </Control>
      ) : (
        <Control label={t('speak_bar_pause')} onClick={() => post({ type: 'speak_pause' })}>
          <Pause className="size-4" />
        </Control>
      )}
      <Control label={t('speak_bar_forward')} onClick={() => post({ type: 'speak_skip', delta: 1 })}>
        <SkipForward className="size-3.5" />
      </Control>
      <Control label={t('speak_stop')} onClick={() => post({ type: 'speak_stop' })}>
        <X className="size-4" />
      </Control>
    </Bar>
  );
}
