import { stepTextScale, THEME_CHOICES } from '@appearance';
import type { AppearanceSettingsConfig, Density } from '@appearance';
import {
  ArrowLeft,
  ArrowUp,
  AudioLines,
  Mic,
  PanelLeft,
  Pause,
  Play,
  SkipForward,
  Square,
  Volume2,
  VolumeOff,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopAgentsView, KeysView, ModelStatusReply } from '@protocol';
import type { AvaBridge, BrainView } from '../shared/ipc';
import { applyAppearance, cachedAppearance } from './appearance';
import { BrowserLive } from './BrowserLive';
import { changeLook as shareLook, onLook } from './views/settings-look/look';
import {
  addSent,
  applyReplies,
  clearFix,
  emptyChat,
  lastAnswer,
  lineKey,
  lastSent,
  markFailed,
  newChatId,
  pendingFix,
  restoreChat,
} from './chat';
import type { ChatLine, ChatState } from './chat';
import { Agents } from './Agents';
import { describeRequest, waitingFirst } from './agents-text';
import { Keys } from './Keys';
import { Ready } from './Ready';
import { back, moved } from './history';
import { Settings } from './Settings';
import { readsAloud } from './voice/speakable';
import { megabytes, MODEL_NAMES, useVoiceIn } from './voice/useVoiceIn';
import type { VoiceIn } from './voice/useVoiceIn';
import { TALK_LINES, useTalk } from './voice/useTalk';
import type { Talk } from './voice/useTalk';
import { useVoiceOut } from './voice/useVoiceOut';
import type { VoiceOut } from './voice/useVoiceOut';
import { Startup } from './Startup';
import { Updates } from './Updates';
import { Icon } from './icons';
import { keepRailCollapsed, Rail, railCollapsed, viewTitle } from './rail';
import { listSettingsSections, listViews } from './views/registry';
import './views/register';
import type { View } from './rail';

declare global {
  interface Window {
    ava: AvaBridge;
  }
}

const CHAT_KEY = 'ava-desktop-chat';
const READ_MS = 1500;
const STATUS_MS = 5000;
// The Keys view reads often while shown (an agent waits on him), and slowly for the tab's count otherwise
const KEYS_SHOWN_MS = 2000;
const KEYS_HIDDEN_MS = 5000;
// The Agents screen: often while shown, slowly for the tab's count otherwise
const AGENTS_SHOWN_MS = 3000;
// Slower than Ava Brain's 15 s "watched" window, so the extension sends often only while the screen is shown
const AGENTS_HIDDEN_MS = 30_000;

// Under this width the rail is a drawer, opened from the pane's menu button
const NARROW = '(max-width: 760px)';

const THEME_LABEL: Record<AppearanceSettingsConfig['theme'], string> = {
  dark: 'Dark',
  light: 'Light',
  system: 'System',
};
const DENSITY_LABEL: Record<Density, string> = { compact: 'Compact', comfortable: 'Comfortable', roomy: 'Roomy' };

function loadChat(): ChatState {
  try {
    return restoreChat(JSON.parse(localStorage.getItem(CHAT_KEY) ?? 'null'), newChatId());
  } catch {
    return emptyChat(newChatId());
  }
}

function Line({ line, voice, speakKey }: { line: ChatLine; voice: VoiceOut; speakKey: string }) {
  if (line.role === 'note') return <div className={`note note-${line.tone}`}>{line.text}</div>;
  const reading = line.role === 'ava' && voice.state.lineId === speakKey;
  return (
    <div className={`bubble bubble-${line.role}`}>
      <div className="bubble-text">{line.text}</div>
      {line.role === 'you' && line.failed ? <div className="bubble-failed">Not sent: {line.failed}</div> : null}
      {line.role === 'ava' ? (
        <button
          type="button"
          className="ghost bubble-read"
          onClick={() => (reading ? voice.stop() : voice.speak(speakKey, line.text))}>
          <Icon icon={reading ? VolumeOff : Volume2} size={14} />
          {reading ? 'Stop reading' : 'Read aloud'}
        </button>
      ) : null}
    </div>
  );
}

/** While Ava speaks: where she is, and pause, skip and stop, as in the extension's player. */
function Player({ voice }: { voice: VoiceOut }) {
  const { state } = voice;
  if (state.status === 'idle') return null;
  return (
    <div className="player" role="group" aria-label="Ava is speaking">
      <span className="muted" aria-live="polite">
        {`${state.status === 'paused' ? 'Paused' : 'Speaking'} · ${state.index + 1} of ${state.total}`}
      </span>
      {state.status === 'paused' ? (
        <button type="button" className="ghost" onClick={voice.resume}>
          <Icon icon={Play} size={14} />
          Resume
        </button>
      ) : (
        <button type="button" className="ghost" onClick={voice.pause}>
          <Icon icon={Pause} size={14} />
          Pause
        </button>
      )}
      <button type="button" className="ghost" onClick={voice.skip}>
        <Icon icon={SkipForward} size={14} />
        Skip
      </button>
      <button type="button" className="ghost" onClick={voice.stop}>
        <Icon icon={Square} size={14} />
        Stop
      </button>
    </div>
  );
}

function LookMenu({
  settings,
  onChange,
}: {
  settings: AppearanceSettingsConfig;
  onChange: (changes: Partial<AppearanceSettingsConfig>) => void;
}) {
  return (
    <div className="look" role="group" aria-label="Look">
      <button
        type="button"
        className="icon"
        aria-label="Smaller text"
        onClick={() => onChange({ textScale: stepTextScale(settings.textScale, -1) })}>
        A−
      </button>
      <span className="look-value" aria-live="polite">
        {settings.textScale}%
      </span>
      <button
        type="button"
        className="icon"
        aria-label="Larger text"
        onClick={() => onChange({ textScale: stepTextScale(settings.textScale, 1) })}>
        A+
      </button>
      <select
        aria-label="Theme"
        value={settings.theme}
        onChange={event => onChange({ theme: event.target.value as AppearanceSettingsConfig['theme'] })}>
        {THEME_CHOICES.map(theme => (
          <option key={theme} value={theme}>
            {THEME_LABEL[theme]}
          </option>
        ))}
      </select>
      <select
        aria-label="Spacing"
        value={settings.density}
        onChange={event => onChange({ density: event.target.value as Density })}>
        {(Object.keys(DENSITY_LABEL) as Density[]).map(density => (
          <option key={density} value={density}>
            {DENSITY_LABEL[density]}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Above the chat box while he talks with Ava (V3): where the turn is, and Stop. */
function TalkNote({ talk }: { talk: Talk }) {
  if (talk.error) {
    return (
      <div className="note note-error" role="alert">
        {talk.error}{' '}
        <button type="button" className="ghost" onClick={talk.dismissError}>
          OK
        </button>
      </div>
    );
  }
  if (talk.phase === 'off') return null;
  return (
    <div className="note listening talk-note" role="status">
      <span>{TALK_LINES[talk.phase]}</span>
      <button type="button" className="ghost" onClick={talk.stop}>
        Stop
      </button>
    </div>
  );
}

/**
 * Above the chat box while he uses his voice (V2): the question before the speech model is fetched, with its size,
 * how far the download is, that Ava is listening, and what went wrong, in plain words.
 */
function ListenNotes({ voiceIn }: { voiceIn: VoiceIn }) {
  const { status, model, error } = voiceIn;
  if (status === 'recording') {
    return (
      <div className="note listening" role="status">
        Listening… click Stop or press Enter when you’re done. Escape drops it.
      </div>
    );
  }
  if (error) {
    return (
      <div className="note note-error" role="alert">
        {error}{' '}
        <button type="button" className="ghost" onClick={voiceIn.dismissError}>
          OK
        </button>
      </div>
    );
  }
  if (status !== 'asking') return null;
  if (!model) {
    return <div className="note">{voiceIn.modelError ?? 'Asking Ava Brain about the speech model…'}</div>;
  }
  if (model.downloading) {
    const { done, total } = model.downloading;
    return (
      <div className="note" role="status">
        Downloading {MODEL_NAMES[model.id]}: {megabytes(done)} of {megabytes(total)}…
      </div>
    );
  }
  return (
    <div className="note listen-ask">
      <p>
        To write down what you say, Ava needs a speech model on this Mac: {MODEL_NAMES[model.id]},{' '}
        <strong>{megabytes(model.bytes)}</strong>, downloaded once from Hugging Face. After that your voice never leaves
        this Mac.
      </p>
      {model.error ? <p className="listen-error">{model.error}</p> : null}
      <div className="listen-actions">
        <button type="button" className="primary" onClick={() => void voiceIn.download()}>
          Download {megabytes(model.bytes)}
        </button>
        <button type="button" className="ghost" onClick={voiceIn.cancel}>
          Not now
        </button>
      </div>
    </div>
  );
}

export function App() {
  const [settings, setSettings] = useState<AppearanceSettingsConfig>(cachedAppearance);
  const [systemDark, setSystemDark] = useState(true);
  const [brain, setBrain] = useState<BrainView | null>(null);
  const [chat, setChat] = useState<ChatState>(loadChat);
  const [draft, setDraft] = useState('');
  const [tab, setTabState] = useState<View>('chat');
  const [collapsed, setCollapsed] = useState(railCollapsed);
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW).matches);
  const [drawer, setDrawer] = useState(false);
  const [model, setModel] = useState<ModelStatusReply | null>(null);
  const [agents, setAgents] = useState<DesktopAgentsView | null>(null);
  const [keys, setKeys] = useState<KeysView | null>(null);
  const [now, setNow] = useState(Date.now());
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  // First open: the window starts on "Get Ava ready" until he is past it (docs/desktop-app.md §7.11)
  const [firstRun, setFirstRun] = useState(false);
  useEffect(() => void window.ava.ready().then(view => setFirstRun(view.firstRun)), []);
  const toModel = () => {
    setTab('settings');
    requestAnimationFrame(() => document.getElementById('model-title')?.scrollIntoView({ block: 'start' }));
  };
  // Where Back goes: the pages he came from
  const [history, setHistory] = useState<string[]>([]);
  const tabRef = useRef<View>('chat');
  const setTab = useCallback((view: View) => {
    // Read before the update runs: React may run it later, when the ref already holds the new page
    const from = tabRef.current;
    setHistory(current => moved(current, from, view));
    tabRef.current = view;
    setTabState(view);
    setOpened(current => (current.has(view) ? current : new Set(current).add(view)));
    setDrawer(false);
  }, []);
  const goBack = () => {
    const step = back(history);
    if (!step) return;
    tabRef.current = step.to as View;
    setTabState(step.to as View);
    setHistory(step.history);
    setOpened(current => (current.has(step.to) ? current : new Set(current).add(step.to)));
    setDrawer(false);
  };
  useEffect(() => {
    const query = window.matchMedia(NARROW);
    const change = () => {
      setNarrow(query.matches);
      if (!query.matches) setDrawer(false);
    };
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  // Escape closes the drawer
  useEffect(() => {
    if (!drawer) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDrawer(false);
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [drawer]);
  const toggleRail = () => {
    if (narrow) setDrawer(open => !open);
    else
      setCollapsed(current => {
        keepRailCollapsed(!current);
        return !current;
      });
  };
  const chatRef = useRef(chat);
  chatRef.current = chat;
  const bottom = useRef<HTMLDivElement>(null);
  const ready = useRef(false);

  // Appearance: the record from the main process, the system's dark mode, applied as on the panel
  useEffect(() => {
    void window.ava.appearance().then(setSettings);
    void window.ava.systemDark().then(setSystemDark);
    return window.ava.onSystemTheme(setSystemDark);
  }, []);
  useEffect(() => applyAppearance(settings, systemDark), [settings, systemDark]);
  // A look taken from Chrome, or changed in Settings › Look, shows in the header's menu at once
  useEffect(() => onLook(setSettings), []);
  const changeLook = useCallback((changes: Partial<AppearanceSettingsConfig>) => {
    setSettings(current => ({ ...current, ...changes }));
    // Shared through Ava Brain now, not on the next round; if Ava Brain is closed it goes on a later one
    void shareLook(changes).catch(() => undefined);
  }, []);

  // Ava Brain's health
  useEffect(() => {
    const read = () => void window.ava.brainStatus().then(setBrain);
    read();
    const timer = setInterval(read, STATUS_MS);
    return () => clearInterval(timer);
  }, []);

  // Ava Keys (#61): what agents ask of him, so the tab can say how many wait even while he chats
  // Read only while the window can be seen: Ava Brain hands asks to the window only while it reads them, so a hidden
  // or minimised window lets the agent's dialog show instead
  const readKeys = useCallback(() => {
    if (document.visibilityState !== 'visible') return;
    void window.ava.keys().then(view => {
      setKeys(view);
      setNow(Date.now());
    });
  }, []);
  useEffect(() => {
    readKeys();
    const timer = setInterval(readKeys, tab === 'keys' ? KEYS_SHOWN_MS : KEYS_HIDDEN_MS);
    document.addEventListener('visibilitychange', readKeys);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', readKeys);
    };
  }, [tab, readKeys]);
  const waiting = keys?.asks.length ?? 0;

  // The Agents screen (#38)
  const readAgents = useCallback(() => {
    if (document.visibilityState !== 'visible') return;
    void window.ava.agents().then(view => {
      setAgents(view);
      setNow(Date.now());
    });
  }, []);
  useEffect(() => {
    readAgents();
    const timer = setInterval(readAgents, tab === 'agents' ? AGENTS_SHOWN_MS : AGENTS_HIDDEN_MS);
    return () => clearInterval(timer);
  }, [tab, readAgents]);
  const agentsWaiting = waitingFirst(agents?.snapshot?.agents ?? []).length;

  // Ava's model (D7a): read when Settings is shown, and when Ava Brain says whether it is ready
  const readModel = useCallback(() => void window.ava.model().then(setModel), []);
  const assistantReady = brain?.state === 'on' && brain.assistantReady;
  useEffect(() => {
    if (tab === 'settings') readModel();
  }, [tab, readModel, assistantReady]);

  // Answers: from now on when the window opens, then every second and a half
  useEffect(() => {
    let stopped = false;
    const timer = setInterval(async () => {
      if (!ready.current) {
        // Where Ava Brain's answers are now; until it can say, nothing old is read again
        const seq = await window.ava.startSeq();
        if (stopped || seq === null) return;
        setChat(current => ({ ...current, seq: Math.max(current.seq, seq) }));
        ready.current = true;
        return;
      }
      const { replies, restarted } = await window.ava.replies(chatRef.current.seq);
      if (replies.length || restarted) setChat(current => applyReplies(current, replies, restarted));
    }, READ_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    localStorage.setItem(CHAT_KEY, JSON.stringify({ chatId: chat.chatId, lines: chat.lines }));
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [chat.chatId, chat.lines]);

  // Ava's voice (docs/desktop-voice.md, V1): read aloud on request, or as answers arrive when he set Always
  const voice = useVoiceOut();
  const { stop: stopVoice, speak: speakVoice, readAloud, ready: voiceReady } = voice;
  // Whether the words in the box, and the last message sent, came from his voice (V2)
  const spokenDraft = useRef(false);
  const lastSendSpoken = useRef(false);
  // Talking with Ava (V3): every answer is read aloud while it is on, whatever "Read answers aloud" says
  const talkOn = useRef(false);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  // Answers already in the chat when it opened, or in a chat switched to, are not read
  const heard = useRef<string | null>(lastAnswer(chat)?.key ?? null);
  const heardChat = useRef(chat.chatId);
  useEffect(() => {
    const newest = lastAnswer(chat);
    if (heardChat.current !== chat.chatId) {
      heardChat.current = chat.chatId;
      heard.current = newest?.key ?? null;
      return;
    }
    // Until his settings are read, an answer waits: it is not marked heard unread
    if (!newest || newest.key === heard.current || !voiceReady) return;
    heard.current = newest.key;
    // "When I used voice": only an answer to a message he spoke
    if (talkOn.current || readsAloud(readAloud, lastSendSpoken.current)) speakVoice(newest.key, newest.line.text);
  }, [chat, readAloud, speakVoice, voiceReady]);
  // Escape quiets her (while the drawer is open, Escape closes the drawer only)
  useEffect(() => {
    if (voice.state.status === 'idle' || drawer) return;
    const quiet = (event: KeyboardEvent) => {
      if (event.key === 'Escape') stopVoice();
    };
    window.addEventListener('keydown', quiet);
    return () => window.removeEventListener('keydown', quiet);
  }, [voice.state.status, stopVoice, drawer]);

  const send = async (words?: string, spoken = false) => {
    const text = (words ?? draft).trim();
    if (!text) return;
    const id = `m${Date.now()}`;
    lastSendSpoken.current = words === undefined ? spokenDraft.current : spoken;
    spokenDraft.current = false;
    if (words === undefined) setDraft('');
    // He moved on: what she was reading stops
    stopVoice();
    setChat(current => addSent(current, text, Date.now(), id));
    const result = await window.ava
      .send(chatRef.current.chatId, text)
      .catch(() => ({ ok: false as const, message: 'Ava Brain did not take it.' }));
    if (!result.ok) setChat(current => markFailed(current, id, result.message ?? 'Ava Brain did not take it.'));
  };

  // His voice (docs/desktop-voice.md, V2): the words land in the box to read over, or go at once after Enter
  const voiceIn = useVoiceIn(voice.lang, (words, sendNow) => {
    const joined = draftRef.current.trim() ? `${draftRef.current.trim()} ${words}` : words;
    if (sendNow) {
      setDraft('');
      void send(joined, true);
    } else {
      setDraft(joined);
      spokenDraft.current = true;
    }
  });
  const listening = voiceIn.status === 'recording';
  const { cancel: cancelListening } = voiceIn;
  useEffect(() => {
    if (!listening) return;
    const quiet = (event: KeyboardEvent) => {
      if (event.key === 'Escape') cancelListening();
    };
    window.addEventListener('keydown', quiet);
    return () => window.removeEventListener('keydown', quiet);
  }, [listening, cancelListening]);
  // Talking with Ava (V3): hands-free until Stop, Escape or leaving the chat
  const talk = useTalk({
    lang: voice.lang,
    send: words => void send(words, true),
    stopSpeaking: stopVoice,
    pauseSpeaking: voice.pause,
    resumeSpeaking: voice.resume,
    speaking: voice.state.status !== 'idle',
    playing: voice.state.status === 'speaking',
    level: voice.level,
    spokenWithin: voice.spokenWithin,
    working: chat.working,
    lastReply:
      chat.lines.length && chat.lines[chat.lines.length - 1].role !== 'you'
        ? chat.lines[chat.lines.length - 1].id
        : undefined,
  });
  talkOn.current = talk.on;
  const { stop: stopTalk } = talk;
  useEffect(() => {
    if (!talk.on && !talk.starting) return;
    const quiet = (event: KeyboardEvent) => {
      if (event.key === 'Escape') stopTalk();
    };
    window.addEventListener('keydown', quiet);
    return () => window.removeEventListener('keydown', quiet);
  }, [talk.on, talk.starting, stopTalk]);
  useEffect(() => {
    if (tab !== 'chat') stopTalk();
  }, [tab, stopTalk]);
  const talkClick = () => {
    if (talk.on || talk.starting) return stopTalk();
    // The speech model first: the same question, with its size, as the Talk button
    if (!voiceIn.model?.installed) return voiceIn.toggle();
    stopVoice();
    void talk.start();
  };
  const micClick = () => {
    // Talking stops her reading
    stopVoice();
    voiceIn.toggle();
  };

  // A view hands words to Ava: the chat shows, and they are sent
  const ask = (words: string) => {
    setTab('chat');
    void send(words);
  };

  // Only a wait when Ava Brain has no model of its own: then the browser answers the chat
  const browserClosed = brain?.state === 'on' && !brain.browserOpen && !brain.assistantReady;
  const needsModel = brain?.state === 'on' && !brain.assistantReady;
  // A model to set, or an answer that failed on it: the form is right in the chat, not a trip to Settings
  const fix = pendingFix(chat);
  // With no model and a chat going (the browser answers it), the form waits behind one button
  const [modelOpen, setModelOpen] = useState(false);
  const formWanted = !firstRun && tab === 'chat' && (fix === 'model' || needsModel);
  const showModelForm = formWanted && (fix === 'model' || chat.lines.length === 0 || modelOpen);
  useEffect(() => {
    if (formWanted) readModel();
  }, [formWanted, readModel]);
  // Fixed somewhere else (Settings, Chrome's key): the setting under the error goes, nothing is asked again
  const modelSign = model
    ? `${model.model?.provider}|${model.model?.baseUrl}|${model.model?.model}|${model.keySet}`
    : '';
  const seenSign = useRef(modelSign);
  useEffect(() => {
    if (seenSign.current && modelSign && seenSign.current !== modelSign && pendingFix(chatRef.current)) {
      setChat(current => clearFix(current));
    }
    seenSign.current = modelSign;
  }, [modelSign]);
  const savedInChat = () => {
    readModel();
    if (!fix) return;
    // Fixed: his last words are asked again, so he does not type them twice
    const words = lastSent(chatRef.current);
    setChat(current => clearFix(current));
    if (words) void send(words);
  };

  return (
    <div className="app" data-narrow={narrow || undefined}>
      <Rail
        view={tab}
        onView={setTab}
        counts={{ keys: waiting, agents: agentsWaiting }}
        brain={brain}
        collapsed={collapsed && !narrow}
        open={drawer}
        onNewChat={() => {
          setChat(emptyChat(newChatId(), chat.seq));
          setTab('chat');
        }}
      />
      {drawer ? <div className="scrim" aria-hidden onClick={() => setDrawer(false)} /> : null}
      <section className="pane">
        <header className="pane-top">
          <button
            type="button"
            className="icon rail-toggle"
            aria-label={narrow ? 'Show the menu' : collapsed ? 'Unfold the sidebar' : 'Fold the sidebar'}
            aria-expanded={narrow ? drawer : !collapsed}
            onClick={toggleRail}>
            <Icon icon={PanelLeft} />
          </button>
          {history.length ? (
            <button
              type="button"
              className="ghost pane-back"
              aria-label={`Back to ${viewTitle(history[history.length - 1])}`}
              onClick={goBack}>
              <Icon icon={ArrowLeft} size={14} />
              Back
            </button>
          ) : null}
          <h1>{viewTitle(tab)}</h1>
          {/* On every page: she keeps speaking when he moves away from the chat */}
          <Player voice={voice} />
        </header>

        {tab === 'keys' ? <Keys view={keys} now={now} onChanged={readKeys} /> : null}
        {tab === 'agents' ? (
          <Agents view={agents} now={now} onChanged={readAgents} onDescribe={words => ask(describeRequest(words))} />
        ) : null}
        {tab === 'settings' ? (
          <div className="settings-view">
            <section className="card look-card">
              <h2>Look</h2>
              <LookMenu settings={settings} onChange={changeLook} />
            </section>
            <section className="card look-card">
              <Ready brain={brain} first={false} onSettings={toModel} />
            </section>
            <Settings status={model} onChanged={readModel} />
            <section className="card look-card">
              <Updates />
            </section>
            <section className="card look-card">
              <Startup />
            </section>
            {listSettingsSections().map(section => (
              <section key={section.id} className="card look-card">
                <h2>{section.title}</h2>
                <section.Component />
              </section>
            ))}
          </div>
        ) : null}
        {/* Feature views stay mounted once opened, so they keep their place; only the shown one reads often */}
        {listViews()
          .filter(item => item.id === tab || opened.has(item.id))
          .map(item => (
            <div key={item.id} className="view" hidden={item.id !== tab}>
              <item.Component active={item.id === tab} go={setTab} ask={ask} />
            </div>
          ))}
        {firstRun && tab === 'chat' ? (
          <div className="settings-view">
            <section className="card look-card">
              <Ready brain={brain} first onDone={() => setFirstRun(false)} onSettings={toModel} />
            </section>
          </div>
        ) : null}
        <main className="chat" aria-live="polite" hidden={tab !== 'chat' || firstRun}>
          {chat.lines.length === 0 ? (
            <div className="empty">
              <h1>What can I do for you?</h1>
              <p>Ask anything. I work on this Mac, and use your browser when a task needs a web page.</p>
              {needsModel ? (
                <p className="muted">
                  Set the model I think with below, and I answer here even with the browser closed.
                </p>
              ) : null}
            </div>
          ) : (
            chat.lines.map((line, index) => (
              <Line key={lineKey(index, line)} line={line} voice={voice} speakKey={lineKey(index, line)} />
            ))
          )}
          {formWanted && !showModelForm ? (
            <p className="muted chat-fix">
              <button type="button" className="ghost" onClick={() => setModelOpen(true)}>
                Set Ava’s model
              </button>{' '}
              and I answer here even with the browser closed.
            </p>
          ) : null}
          {showModelForm ? (
            <div className="card chat-fix">
              <Settings inline status={model} onChanged={readModel} onSaved={savedInChat} />
              <p className="muted">
                {fix ? 'Saving asks your last message again. ' : ''}
                <button type="button" className="ghost" onClick={toModel}>
                  Open Settings › Model
                </button>
              </p>
            </div>
          ) : null}
          <BrowserLive chatId={chat.chatId} working={chat.working} />
          {chat.working ? <div className="working">Ava is working…</div> : null}
          <div ref={bottom} />
        </main>

        <footer className="composer" hidden={tab !== 'chat' || firstRun}>
          {browserClosed ? (
            <div className="note note-hold">Your browser is closed. Open it and I’ll answer; your message waits.</div>
          ) : null}
          <TalkNote talk={talk} />
          <ListenNotes voiceIn={voiceIn} />
          <form
            onSubmit={event => {
              event.preventDefault();
              void send();
            }}>
            <textarea
              aria-label="Message Ava"
              placeholder="Message Ava"
              value={draft}
              rows={2}
              onChange={event => {
                setDraft(event.target.value);
                if (!event.target.value.trim()) spokenDraft.current = false;
              }}
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  if (listening) void voiceIn.finish(true);
                  // While his words are being written down, Enter waits for them
                  else if (voiceIn.status !== 'writing') void send();
                }
              }}
            />
            <button
              type="button"
              className={`mic${listening ? ' mic-on' : ''}`}
              aria-label={listening ? 'Stop listening' : 'Talk instead of typing'}
              aria-pressed={listening}
              title={listening ? 'Stop listening (Escape drops it)' : 'Talk instead of typing'}
              disabled={voiceIn.status === 'writing' || talk.on || talk.starting}
              onClick={micClick}>
              <Icon icon={listening ? Square : Mic} />
              {listening ? 'Stop' : voiceIn.status === 'writing' ? 'Writing…' : 'Talk'}
            </button>
            <button
              type="button"
              className={`mic${talk.on ? ' mic-on' : ''}`}
              aria-pressed={talk.on}
              title={talk.on ? 'Stop talking with Ava (Escape)' : 'Talk with Ava hands-free: she answers aloud'}
              disabled={listening || voiceIn.status === 'writing'}
              onClick={talkClick}>
              <Icon icon={talk.on || talk.starting ? Square : AudioLines} />
              {talk.on || talk.starting ? 'Stop' : 'Hands-free'}
            </button>
            <button type="submit" className="primary" disabled={!draft.trim() || listening}>
              <Icon icon={ArrowUp} />
              Send
            </button>
          </form>
        </footer>
      </section>
    </div>
  );
}
