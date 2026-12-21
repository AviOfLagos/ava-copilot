import type { AppearanceSettingsConfig } from '@appearance';
import {
  ArrowLeft,
  ArrowUp,
  AudioLines,
  Mic,
  Paperclip,
  PanelLeft,
  Pause,
  Play,
  SkipForward,
  Square,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChatAttachment, DesktopAgentsView, DesktopBrowserEnded, KeysView, ModelStatusReply } from '@protocol';
import type { AvaBridge, BrainView } from '../shared/ipc';
import { RESTART_BANNER, RESTART_BANNER_DETAIL } from './keep-running-text';
import { nextTextScale } from '../shared/text-size';
import type { TextSizeChange } from '../shared/text-size';
import { applyAppearance, cachedAppearance } from './appearance';
import { BrowserEndedCard, BrowserLive } from './BrowserLive';
import { DangerBanner } from './views/settings-permissions/DangerBanner';
import { changeLook as shareLook, onLook } from './views/settings-look/look';
import {
  addSent,
  applyReplies,
  askedBefore,
  chatRows,
  groupHelperRows,
  withBrowserCards,
  clearFix,
  emptyChat,
  lastAnswer,
  lastEditable,
  lineKey,
  lastSent,
  markFailed,
  CHAT_KEY,
  chatStorageKey,
  newChatId,
  pendingFix,
  repliesTo,
  startingChat,
  windowChatId,
} from './chat';
import type { ChatState } from './chat';
import { canAdd, readAttachment, sizeLabel } from './chat/attachments';
import { ChatList } from './chat/ChatList';
import { AUTO_STILL_ASKS, ChatTop } from './chat/ChatTop';
import { ContextPane } from './chat/ContextPane';
import { chatContext, contextEmpty, contextPaneOpen, keepContextPane } from './chat/context';
import { chatSides, isRoomy } from './chat/layout';
import type { ChatDrawer } from './chat/layout';
import { backToBox, enqueue, merge, removeQueued } from './chat/queue';
import type { Queued, Queues } from './chat/queue';

// His typed answer to a waiting ask ("YES 4821"): Ava Brain settles it at once, so it never waits in the queue
const YES_CODE = /^\s*yes[\s,.:!-]*\d{4}/i;
import { QueuedList } from './chat/QueuedList';
import { AskCard } from './chat/AskCard';
import { HelpersCard } from './chat/HelpersCard';
import { QuestionCard } from './chat/QuestionCard';
import { AvaMark, LiveTurn, Message } from './chat/Message';
import { greeting, STARTERS } from './chat/starters';
import { useChats } from './chat/useChats';
import './chat/chat.css';
import { Agents } from './Agents';
import { describeRequest, waitingFirst } from './agents-text';
import { Keys } from './Keys';
import { Ready } from './Ready';
import { back, moved } from './history';
import { Settings } from './Settings';
import { readsAloud } from './voice/speakable';
import { megabytes, MODEL_NAMES, useVoiceIn } from './voice/useVoiceIn';
import type { VoiceIn } from './voice/useVoiceIn';
import { TALK_LINES, talkEngine, useTalk } from './voice/useTalk';
import type { Talk } from './voice/useTalk';
import { useVoiceOut } from './voice/useVoiceOut';
import { runSpokenCommand } from './voice/commands';
import type { VoiceOut } from './voice/useVoiceOut';
import { useTeamVoice } from './views/inbox/useTeamVoice';
import { Icon } from './icons';
import { modelChoices, presetFor } from './model-presets';
import { keepRailCollapsed, Rail, railCollapsed, viewTitle } from './rail';
import { chosenWorkspace, isNavToggle, keepWorkspace } from './shell/nav';
import { hubTabs, placeOf, settingsPaneFor } from './shell/places';
import { WorkspaceRail } from './shell/WorkspaceRail';
import { useRailWorkspaces } from './shell/useRailWorkspaces';
import { OPEN_VIEW_EVENT, listViews } from './views/registry';
import { SettingsPage } from './views/settings-page/SettingsPage';
import { openTarget } from './views/focus';
import { SAY_NOTICE_EVENT, isSayNotice, showMacNotice } from './views/notify';
import { keysNotice, newKeysAsks } from './keys-notice';
import './views/register';
import type { View } from './rail';

// How long the live voice waits for Ava's answer before telling him it will be in the chat
const ASK_WAIT_MS = 3 * 60_000;

declare global {
  interface Window {
    ava: AvaBridge;
  }
}

const CHATS_LIST_KEY = 'ava-desktop-chats-list';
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

// A chat in a window of its own (#213): that window starts on it and keeps its own copy
const WINDOW_CHAT = windowChatId(location.search);
const CHAT_STORE = chatStorageKey(CHAT_KEY, WINDOW_CHAT);

function loadChat(): ChatState {
  const fallback = WINDOW_CHAT ?? newChatId();
  try {
    return startingChat(JSON.parse(localStorage.getItem(CHAT_STORE) ?? 'null'), fallback, WINDOW_CHAT);
  } catch {
    return emptyChat(fallback);
  }
}

/** A newer Ava.app was installed while this one runs: one click restarts into it (it also does so when he is away). */
function RestartBanner() {
  const [newBuild, setNewBuild] = useState(false);
  useEffect(() => {
    const read = () =>
      void window.ava
        .keepRunning()
        .then(view => setNewBuild(view.newBuild))
        .catch(() => undefined);
    read();
    const timer = setInterval(read, 30_000);
    return () => clearInterval(timer);
  }, []);
  if (!newBuild) return null;
  return (
    <div className="note note-hold restart-banner" role="status">
      <span>
        <strong>{RESTART_BANNER}</strong> {RESTART_BANNER_DETAIL}
      </span>
      <button type="button" className="primary" onClick={() => void window.ava.restart()}>
        Restart to update
      </button>
    </div>
  );
}

/**
 * The speaking widget (docs/team-plan.md §1, #45): shown only while a voice plays, or while Quiet / Do not disturb
 * is on. Who is speaking, Pause / Play, Skip, Stop, Quiet, and Hide for this line.
 */
function Player({ voice }: { voice: VoiceOut }) {
  const { state, floor } = voice;
  const [hidden, setHidden] = useState<string | null>(null);
  const speaker = floor.speaking?.source;
  if (floor.mode !== 'talk') {
    return (
      <div className="player" role="group" aria-label="Voice is quiet">
        <span className="muted" aria-live="polite">
          {floor.mode === 'dnd' ? 'Do not disturb: nothing is spoken' : 'Quiet: nothing is spoken'}
        </span>
        <button type="button" className="ghost" onClick={() => voice.setMode('talk')}>
          Turn voice on
        </button>
      </div>
    );
  }
  if (state.status === 'idle' || hidden === state.lineId) return null;
  const label = speaker?.name ?? 'Ava';
  return (
    <div className="player" role="group" aria-label={`${label} is speaking`}>
      {speaker?.color && <span className="player-dot" style={{ background: speaker.color }} aria-hidden="true" />}
      <span className="muted" aria-live="polite">
        {`${label} · ${state.status === 'paused' ? 'Paused' : 'Speaking'} · ${state.index + 1} of ${state.total}`}
        {floor.waiting.length ? ` · ${floor.waiting.length} waiting` : ''}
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
      <button type="button" className="ghost" onClick={() => voice.setMode('quiet')}>
        Quiet
      </button>
      <button type="button" className="ghost" onClick={() => setHidden(state.lineId)}>
        Hide
      </button>
    </div>
  );
}

/** What was said aloud (and what was held back), with who said it; each can be played again (#45). */
function Captions({ voice }: { voice: VoiceOut }) {
  const [open, setOpen] = useState(false);
  const lines = voice.captions.slice(-8).reverse();
  if (!lines.length) return null;
  return (
    <div className="captions">
      <button type="button" className="ghost small" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide captions' : 'Captions'}
      </button>
      {open ? (
        <ul aria-label="What was spoken">
          {lines.map(line => (
            <li key={`${line.id}-${line.at}`}>
              <strong>{line.source.name}</strong>
              {line.spoken ? '' : ' (not spoken)'}: {line.text.length > 160 ? `${line.text.slice(0, 160)}…` : line.text}{' '}
              <button
                type="button"
                className="ghost small"
                aria-label={`Play again: ${line.source.name}`}
                onClick={() => voice.speak(line.id, line.text, { who: line.source, requested: true })}>
                Replay
              </button>
            </li>
          ))}
        </ul>
      ) : null}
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
    <div className="note listening talk-note" role="status" data-phase={talk.phase}>
      {/* Who has the turn, at a glance: him (still, then moving as he talks), Ava thinking, Ava speaking */}
      <span className="voice-meter" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
      </span>
      <span className="talk-line">
        {TALK_LINES[talk.phase]}
        {talk.notice && <small className="talk-why">{talk.notice}</small>}
      </span>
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

// One text size change at a time, each reading the size the last one saved: a held ⌘= loses no step
let textSizeQueue: Promise<unknown> = Promise.resolve();
function textSizeChange(change: TextSizeChange): Promise<unknown> {
  textSizeQueue = textSizeQueue
    .then(async () => {
      const fold = 'pending' in change ? await window.ava.takeZoomFold() : null;
      if ('pending' in change && fold === null) return;
      const current = await window.ava.appearance();
      const textScale = nextTextScale(current.textScale, fold === null ? change : { fold });
      // Saved here, then shared through Ava Brain; onLook shows it in the header at once
      if (textScale !== current.textScale) await shareLook({ textScale });
    })
    .catch(() => undefined);
  return textSizeQueue;
}

/** The pill on other pages while the chat goes on (#434). */
export function workingLine(talking: boolean, working: boolean): string {
  if (talking) return working ? 'Talking · Ava is working' : 'Talking with Ava';
  return 'Ava is working';
}

export function App() {
  const [settings, setSettings] = useState<AppearanceSettingsConfig>(cachedAppearance);
  const [systemDark, setSystemDark] = useState(true);
  const [brain, setBrain] = useState<BrainView | null>(null);
  const [chat, setChat] = useState<ChatState>(loadChat);
  const [draft, setDraft] = useState('');
  const [tab, setTabState] = useState<View>('home');
  // The page drawn under Settings (direction B, #423)
  const faceRef = useRef<View>('home');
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
  // Home's box holds its words until this is known, so they never land under the walk-through
  const [readyKnown, setReadyKnown] = useState(false);
  useEffect(
    () =>
      void window.ava.ready().then(view => {
        setFirstRun(view.firstRun);
        setReadyKnown(true);
        // The first run's walk-through lives in the chat page
        if (view.firstRun && tabRef.current === 'home') {
          tabRef.current = 'chat';
          setTabState('chat');
        }
      }),
    [],
  );
  // The part of Settings shown, kept while he is on another page
  const [settingsPane, setSettingsPane] = useState('general');
  const toModel = () => {
    setSettingsPane('model');
    setTab('settings');
  };
  // Where Back goes: the pages he came from
  const [history, setHistory] = useState<string[]>([]);
  const tabRef = useRef<View>('home');
  const setTab = useCallback((asked: View) => {
    // A page that moved into Settings (shell/places.ts) opens there, so every old link and notification still lands
    const pane = settingsPaneFor(asked);
    if (pane) setSettingsPane(pane);
    const view = pane ? 'settings' : asked;
    // Read before the update runs: React may run it later, when the ref already holds the new page
    const from = tabRef.current;
    // Settings sits over a page and is never a step of Back: leaving it counts from the page under it
    const page = from === 'settings' ? faceRef.current : from;
    if (view !== 'settings') setHistory(current => moved(current, page, view));
    tabRef.current = view;
    setTabState(view);
    setOpened(current => (current.has(view) ? current : new Set(current).add(view)));
    setDrawer(false);
  }, []);
  // Settings opens over the page he was on (direction B, #423): that page stays drawn under it
  if (tab !== 'settings') faceRef.current = tab;
  const face = tab === 'settings' ? faceRef.current : tab;
  const closeSettings = useCallback(() => setTab(faceRef.current), [setTab]);
  useEffect(() => {
    if (tab !== 'settings') return;
    // Where his keys were before, so closing gives them back
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Tab') {
        // Tab stays inside the sheet while it is open
        const sheet = document.querySelector<HTMLElement>('.settings-sheet');
        const stops = sheet
          ? [
              ...sheet.querySelectorAll<HTMLElement>(
                'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
              ),
            ].filter(stop => stop.offsetParent !== null)
          : [];
        if (!stops.length) return;
        const at = stops.indexOf(document.activeElement as HTMLElement);
        const next = event.shiftKey ? (at <= 0 ? stops.length - 1 : at - 1) : at === stops.length - 1 ? 0 : at + 1;
        if (at === -1 || at === (event.shiftKey ? 0 : stops.length - 1)) {
          event.preventDefault();
          stops[at === -1 ? 0 : next].focus();
        }
        return;
      }
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // Escape in a field he is typing in leaves the field first, so an edit is not lost with the sheet
      const target = event.target instanceof HTMLElement ? event.target : null;
      const typing =
        target &&
        !target.matches('.settings-search input') &&
        (target.isContentEditable || target.matches('input, textarea, select, [role="textbox"]'));
      event.preventDefault();
      if (typing) {
        target.blur();
        return;
      }
      closeSettings();
    };
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('keydown', close);
      if (before?.isConnected) before.focus();
    };
  }, [tab, closeSettings]);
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
  // A Mac notification's click opens its page (the page itself finds the item, views/focus.ts)
  useEffect(() => {
    const open = (event: Event) => {
      const id = (event as CustomEvent<unknown>).detail;
      // 'keys' is a Settings pane (shell/places.ts), not a registered view: setTab opens it there
      if (id === 'chat' || id === 'keys' || (typeof id === 'string' && listViews().some(view => view.id === id)))
        setTab(id);
    };
    window.addEventListener(OPEN_VIEW_EVENT, open);
    return () => window.removeEventListener(OPEN_VIEW_EVENT, open);
  }, [setTab]);
  // An ava:// link opened Ava (main.ts): the item is shown, as for a notification's click, but never changed
  useEffect(() => window.ava.onOpenTarget?.(target => openTarget(target, 'link')), []);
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
  // ⌘\ or ⌘B folds the tree on every page (direction B, #417)
  const toggleRef = useRef(toggleRail);
  toggleRef.current = toggleRail;
  useEffect(() => {
    const fold = (event: KeyboardEvent) => {
      if (!isNavToggle(event) || event.defaultPrevented) return;
      event.preventDefault();
      toggleRef.current();
    };
    window.addEventListener('keydown', fold);
    return () => window.removeEventListener('keydown', fold);
  }, []);
  // The workspace chosen in the rail; the tree shows its name
  const [workspaceId, setWorkspaceId] = useState<string | null>(chosenWorkspace);
  const workspaces = useRailWorkspaces(workspaceId);
  const chooseWorkspace = (id: string) => {
    setWorkspaceId(id);
    keepWorkspace(id);
    setTab('workspace');
  };
  const chatRef = useRef(chat);
  chatRef.current = chat;
  const bottom = useRef<HTMLDivElement>(null);
  const ready = useRef(false);
  // His chats, kept in Ava Brain (docs/desktop-chat-parity.md)
  // Kept in step on every page (#434): a running answer keeps streaming while he looks at Tasks or Home
  const chats = useChats({
    chat,
    setChat,
    active: brain?.state === 'on',
    shown: tab === 'chat',
    windowChat: WINDOW_CHAT,
    workspace: workspaces.current?.id ?? null,
  });
  const [listOpen, setListOpen] = useState(() => localStorage.getItem(CHATS_LIST_KEY) !== 'closed');
  // The open chat's ended browser tasks, each with its last picture
  const [browserEnded, setBrowserEnded] = useState<DesktopBrowserEnded[]>([]);
  // Below ROOMY the chats list and the context pane are drawers over the thread (chat/layout.ts)
  const roomyNow = () =>
    isRoomy(window.innerWidth, parseFloat(getComputedStyle(document.documentElement).getPropertyValue('zoom')) || 1);
  const [roomy, setRoomy] = useState(roomyNow);
  const [chatDrawer, setChatDrawer] = useState<ChatDrawer>(null);
  // Read again when the window is resized and when his Text size changes the page's zoom
  useEffect(() => {
    const change = () => {
      const next = roomyNow();
      setRoomy(current => {
        if (current !== next) setChatDrawer(null);
        return next;
      });
    };
    // After the frame, so a new Text size is already applied to the page
    const frame = requestAnimationFrame(change);
    window.addEventListener('resize', change);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', change);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings]);
  const roomyRef = useRef(roomy);
  roomyRef.current = roomy;
  const toggleList = useCallback(() => {
    if (!roomyRef.current) return setChatDrawer(open => (open === 'list' ? null : 'list'));
    setListOpen(open => {
      localStorage.setItem(CHATS_LIST_KEY, open ? 'closed' : 'open');
      return !open;
    });
  }, []);
  // The context pane on the right of the chat (#419): open unless he closed it
  const [contextOpen, setContextOpen] = useState(contextPaneOpen);
  const toggleContext = useCallback(() => {
    if (!roomyRef.current) return setChatDrawer(open => (open === 'context' ? null : 'context'));
    setContextOpen(open => {
      keepContextPane(!open);
      return !open;
    });
  }, []);
  // Read again only when the kept tool steps or the requests change, not on every streamed word
  const toolLines = useMemo(() => chat.lines.filter(line => line.role === 'ava' && line.tools?.length), [chat.lines]);
  const toolKey = toolLines.map(line => `${line.id}:${line.role === 'ava' ? (line.tools?.length ?? 0) : 0}`).join(',');
  // Read even while the pane is closed: its switch says whether there is anything to show
  const context = useMemo(
    () => chatContext(toolLines, chats.requests ?? []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [toolKey, chats.requests],
  );
  const sides = chatSides({ roomy, listOpen, contextOpen, hasContext: !contextEmpty(context), drawer: chatDrawer });
  // An emptied context does not leave its drawer waiting to pop open again
  const hasContext = !contextEmpty(context);
  useEffect(() => {
    if (!hasContext) setChatDrawer(open => (open === 'context' ? null : open));
  }, [hasContext]);
  // Opening a chat from the drawer, or leaving the chat page, closes the drawer
  useEffect(() => setChatDrawer(null), [chat.chatId, tab]);
  useEffect(() => {
    if (!chatDrawer) return;
    const close = (event: KeyboardEvent) => {
      // Escape still reaches the chat's own handler: it is how he stops Ava, and a drawer never takes that away
      if (event.key === 'Escape') setChatDrawer(null);
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [chatDrawer]);
  const searchRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  // The kept message ↑ brought back into the box: sending it edits that message
  const [editingMid, setEditingMid] = useState<number | null>(null);
  useEffect(() => setEditingMid(null), [chat.chatId]);

  // Appearance: the record from the main process, the system's dark mode, applied as on the panel
  useEffect(() => {
    void window.ava.appearance().then(setSettings);
    void window.ava.systemDark().then(setSystemDark);
    return window.ava.onSystemTheme(setSystemDark);
  }, []);
  useEffect(() => applyAppearance(settings, systemDark), [settings, systemDark]);
  // ⌘=, ⌘− and ⌘0 (and a page zoom from before, folded in once) move Text size, shared like his own change
  useEffect(() => {
    const unsubscribe = window.ava.onTextSize(change => void textSizeChange(change));
    // A fold that waited from before this window listened
    void textSizeChange({ pending: true });
    return unsubscribe;
  }, []);
  // A look taken from Chrome, or changed in Settings › Look, shows in General at once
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
    const timer = setInterval(readKeys, tab === 'settings' && settingsPane === 'keys' ? KEYS_SHOWN_MS : KEYS_HIDDEN_MS);
    document.addEventListener('visibilitychange', readKeys);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', readKeys);
    };
  }, [tab, settingsPane, readKeys]);
  const waiting = keys?.asks.length ?? 0;
  // An agent's ask the moment it arrives: who needs him and what for, its click opens Ava Keys, and it is read aloud
  // when he is away from the window. Once each; with Ava Keys in front the card itself tells him
  const keysTold = useRef(new Set<string>());
  useEffect(() => {
    if (!keys) return;
    const watching = document.hasFocus() && tab === 'settings' && settingsPane === 'keys';
    for (const ask of newKeysAsks(keys.asks, keysTold.current, watching)) showMacNotice(keysNotice(ask));
  }, [keys, tab, settingsPane]);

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
    const timer = setInterval(
      readAgents,
      tab === 'settings' && settingsPane === 'agents' ? AGENTS_SHOWN_MS : AGENTS_HIDDEN_MS,
    );
    return () => clearInterval(timer);
  }, [tab, settingsPane, readAgents]);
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
    localStorage.setItem(CHAT_STORE, JSON.stringify({ chatId: chat.chatId, lines: chat.lines }));
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [chat.chatId, chat.lines]);

  // Ava's voice (docs/desktop-voice.md, V1): read aloud on request, or as answers arrive when he set Always
  const voice = useVoiceOut();
  const { stop: stopVoice, moveOn: moveOnVoice, speak: speakVoice, readAloud, ready: voiceReady } = voice;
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
  // The agents' answers in their DMs reach his ears only through the floor (#47)
  useTeamVoice(speakVoice, () => readAloud === 'always' || talkOn.current);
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
    // Words the live voice already said aloud, kept in the chat (#434): never read a second time
    if (newest.line.role === 'ava' && newest.line.voice) return;
    // "When I used voice": only an answer to a message he spoke
    if (talkOn.current || readsAloud(readAloud, lastSendSpoken.current)) speakVoice(newest.key, newest.line.text);
  }, [chat, readAloud, speakVoice, voiceReady]);
  // A notice that needs him, while he is away from the window (views/notify.ts): said first, before answers and
  // updates, in his chosen voice. Quiet and Do not disturb hold it back like any other line
  useEffect(() => {
    const say = (event: Event) => {
      const notice = (event as CustomEvent<unknown>).detail;
      if (isSayNotice(notice)) speakVoice(`notice:${notice.id}`, notice.words, { kind: 'ask' });
    };
    window.addEventListener(SAY_NOTICE_EVENT, say);
    return () => window.removeEventListener(SAY_NOTICE_EVENT, say);
  }, [speakVoice]);
  // Escape quiets her (while the drawer is open, Escape closes the drawer only)
  useEffect(() => {
    if (voice.state.status === 'idle' || drawer) return;
    const quiet = (event: KeyboardEvent) => {
      if (event.key === 'Escape') stopVoice();
    };
    window.addEventListener('keydown', quiet);
    return () => window.removeEventListener('keydown', quiet);
  }, [voice.state.status, stopVoice, drawer]);

  // Messages he sends while she is still answering wait here, per chat, and go when she is done (#271)
  const [queues, setQueues] = useState<Queues>({});
  const queue = queues[chat.chatId] ?? [];
  const setQueue = (chatId: string, update: (items: Queued[]) => Queued[]) =>
    setQueues(current => {
      const items = update(current[chatId] ?? []);
      const next = { ...current };
      if (items.length) next[chatId] = items;
      else delete next[chatId];
      return next;
    });

  const send = async (words?: string, spoken = false, again?: ChatAttachment[]) => {
    const text = (words ?? draft).trim();
    // Typed words go with what he attached; words from his voice or a view go on their own; an edit keeps its own
    const files = again ?? (words === undefined ? attachments : []);
    if (!text && !files.length) return;
    const saidAloud = words === undefined ? spokenDraft.current : spoken;
    spokenDraft.current = false;
    if (words === undefined) {
      setDraft('');
      setAttachments([]);
    }
    // She is still answering: it waits, shown above the box, and goes when she is done
    // except his "YES <code>" for a waiting ask: the turn is waiting on it
    const answersAsk = YES_CODE.test(text);
    if (chatRef.current.working && !again && !answersAsk) {
      const item: Queued = {
        id: `q${Date.now()}${Math.random().toString(36).slice(2, 6)}`,
        text,
        attachments: files,
        spoken: saidAloud,
      };
      setQueue(chatRef.current.chatId, items => enqueue(items, item));
      return;
    }
    await deliver(text, files, saidAloud);
  };

  const deliver = async (text: string, files: ChatAttachment[], spoken: boolean) => {
    const id = `m${Date.now()}`;
    lastSendSpoken.current = spoken;
    // He moved on: what she was reading stops
    moveOnVoice();
    const meta = files.map(file => ({ name: file.name, kind: file.kind, mime: file.mime, size: file.size }));
    setChat(current => addSent(current, text, Date.now(), id, meta));
    const result = await chats.send(text, files, spoken);
    if (!result.ok) setChat(current => markFailed(current, id, result.message ?? 'Ava Brain did not take it.'));
  };

  // Edit and send again: what came after his message goes, then the new words are asked (Claude Code's rewind)
  const editResend = async (mid: number, text: string) => {
    const files = await chats.rewind(mid);
    if (files) void send(text, false, files);
  };
  const askAgain = (answer: ChatState['lines'][number]) => {
    const asked = askedBefore(chatRef.current, answer);
    if (asked?.mid !== undefined) void editResend(asked.mid, asked.text);
  };
  const retry = (line: ChatState['lines'][number] & { role: 'you' }) => {
    setChat(current => ({ ...current, lines: current.lines.filter(item => item.id !== line.id) }));
    void send(line.text);
  };

  // Her answer ended: what waited goes as one message. Stop puts it back in the box instead (stopAndKeep)
  const brainOn = brain?.state === 'on';
  useEffect(() => {
    // Only once the chat was read from Ava Brain since it opened: until then "not working" may just be unknown
    if (chat.working || !queue.length || !brainOn || chats.loadedId !== chat.chatId) return;
    const chatId = chat.chatId;
    const next = merge(queue);
    setQueue(chatId, () => []);
    if (next) void deliver(next.text, next.attachments, next.spoken);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.working, chat.chatId, queue, brainOn, chats.loadedId]);
  // Stop: she stops, and what waited comes back into the box to send or change
  const stopAndKeep = () => {
    const waiting = queues[chatRef.current.chatId] ?? [];
    if (waiting.length) {
      setDraft(current => backToBox(waiting, current));
      setAttachments(current => [...current, ...waiting.flatMap(item => item.attachments)]);
      setQueue(chatRef.current.chatId, () => []);
    }
    chats.stop();
  };
  // "Send now": she stops, and what waited goes at once (the effect above sends it when she has stopped)
  const sendNow = () => chats.stop();
  // Edit a waiting message: it comes back into the box, after what he is typing
  const editQueued = (item: Queued) => {
    setQueue(chatRef.current.chatId, items => removeQueued(items, item.id));
    setDraft(current => [current.trim(), item.text].filter(Boolean).join('\n\n'));
    if (item.attachments.length) setAttachments(current => [...current, ...item.attachments]);
    requestAnimationFrame(() => composerRef.current?.focus());
  };

  // Files and pictures with the next message: picked, pasted or dropped
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const [attachNote, setAttachNote] = useState<string | null>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const attach = async (files: FileList | File[]) => {
    setAttachNote(null);
    for (const file of Array.from(files)) {
      const picked = await readAttachment(file);
      if (!picked.ok) {
        setAttachNote(`${picked.name}: ${picked.why}`);
        continue;
      }
      // Added to the list as it is now, so two quick drops or pastes both land
      const why = canAdd(attachmentsRef.current, picked.file);
      if (why) {
        setAttachNote(why);
        break;
      }
      attachmentsRef.current = [...attachmentsRef.current, picked.file];
      setAttachments(attachmentsRef.current);
    }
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
  // The live voice's requests (V7): each goes to the chat as his message, and Ava's answer comes back as text once
  // she stopped working on it. Not read aloud by the Mac's voice: the live voice says it
  const asking = useRef<{ resolve: (text: string) => void; request: string; since: number; timer: number } | null>(
    null,
  );
  const askAva = (request: string) =>
    new Promise<string>(resolve => {
      const before = asking.current;
      if (before) {
        window.clearTimeout(before.timer);
        before.resolve('A newer request replaced this one.');
      }
      const timer = window.setTimeout(() => {
        if (asking.current?.resolve !== resolve) return;
        asking.current = null;
        resolve('Ava is still working on it. Her answer will be in the chat; tell him so.');
      }, ASK_WAIT_MS);
      asking.current = { resolve, request: request.trim(), since: Date.now(), timer };
      void send(request, false);
    });
  useEffect(() => {
    const waiting = asking.current;
    if (!waiting || chat.working) return;
    const replies = repliesTo(chat.lines, waiting.request, waiting.since);
    if (!replies) return;
    window.clearTimeout(waiting.timer);
    asking.current = null;
    waiting.resolve(replies.slice(0, 6000));
  }, [chat.working, chat.lines]);
  // Talking with Ava (V3): hands-free until Stop or Escape; it carries on while he looks at another page (#434)
  const talk = useTalk({
    ask: askAva,
    record: chats.keepVoice,
    lang: voice.lang,
    // A spoken command (stop, give me a sec, quiet, carry on, skip) is obeyed, not sent as a message
    send: words => {
      if (
        !runSpokenCommand(words, voice, {
          speaking: voice.state.status !== 'idle',
          held: voice.floor.paused || voice.floor.mode !== 'talk' || voice.state.status === 'paused',
        })
      )
        void send(words, true);
    },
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
  const talkClick = () => {
    if (talk.on || talk.starting) return stopTalk();
    // The speech model first: the same question, with its size, as the Talk button (the live voice hears him itself)
    if (talkEngine() !== 'live' && !voiceIn.ready) return voiceIn.toggle();
    stopVoice();
    void talk.start();
  };
  const micClick = () => {
    // Talking stops her reading; the queue waits until his message is sent
    stopVoice();
    voiceIn.toggle();
  };

  // The newest request still waiting: the one ⌘↵ answers
  const newestOpen = chats.requests?.filter(item => item.status === 'open' && item.approval).at(-1)?.id ?? null;
  // Claude Code's keys (docs/desktop-chat-parity.md): ⌘N new chat, ⌘K search, ⌘⇧S the list, Escape stops Ava
  const { startNew: newChat } = chats;
  const stopTurn = useRef(stopAndKeep);
  stopTurn.current = stopAndKeep;
  const working = chat.working;
  useEffect(() => {
    if (tab !== 'chat' || firstRun) return;
    const keys = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (mod && !event.shiftKey && event.key.toLowerCase() === 'n') {
        event.preventDefault();
        newChat();
        requestAnimationFrame(() => composerRef.current?.focus());
      } else if (mod && !event.shiftKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (!(roomy ? listOpen : chatDrawer === 'list')) toggleList();
        requestAnimationFrame(() => searchRef.current?.focus());
      } else if (mod && event.shiftKey && event.key.toLowerCase() === 's') {
        event.preventDefault();
        toggleList();
      } else if (event.key === 'Escape' && working && !event.defaultPrevented) {
        stopTurn.current();
      }
    };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  }, [tab, firstRun, newChat, stopTurn, working, listOpen, toggleList, roomy, chatDrawer]);
  // The chat's model picker, and Home's chip, offer the provider set in Settings
  useEffect(() => {
    if ((tab === 'chat' || tab === 'home') && brain?.state === 'on') readModel();
  }, [tab, brain?.state, readModel]);

  // A view hands words to Ava: the chat shows, and they are sent
  const ask = (words: string) => {
    setTab('chat');
    void send(words);
  };
  // Home's box: a new chat, then the words, sent once the new chat is the one shown
  const [opening, setOpening] = useState<{ words: string; model: string | null } | null>(null);
  const startChat = (words: string, chosen: string | null = null, workspaceId?: string | null) => {
    // A window pinned to one chat cannot start another: the words go to that chat, as any view's would
    if (WINDOW_CHAT) return ask(words);
    // Filed in the workspace Home's chip names (null: General), else the one on screen
    chats.startNew(workspaceId);
    setTab('chat');
    setOpening({ words, model: chosen });
  };
  const openChat = (chatId: string) => {
    setTab('chat');
    void chats.open(chatId);
  };
  // Home's model chip: Settings' model and the others of its provider, as the chat's own picker offers
  const homeModel = (() => {
    const set = model?.model;
    if (!set) return null;
    // A chip has room for the name only: "Claude Opus 5.5", not what it is best for
    const short = (label: string) => label.split(' · ')[0] ?? label;
    const all = modelChoices(presetFor(set.provider));
    const own = all.find(choice => choice.id === set.model);
    return {
      name: own ? short(own.label) : set.model,
      choices: all
        .filter(choice => choice.id !== set.model)
        .map(choice => ({ id: choice.id, label: short(choice.label) })),
    };
  })();
  useEffect(() => {
    // Held through the first-run walk-through; sent once the new, empty chat is the one shown
    if (opening === null || !readyKnown || firstRun || chat.lines.length) return;
    setOpening(null);
    // The chosen model is the new chat's before its first words go
    void (opening.model ? chats.setModel(opening.model).catch(() => {}) : Promise.resolve()).then(() =>
      send(opening.words),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opening, chat.chatId, readyKnown, firstRun]);

  // Only a wait when Ava Brain has no model of its own: then the browser answers the chat
  const lastAvaIndex = chat.lines.findLastIndex(line => line.role === 'ava');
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

  // A page that lives in Settings now (shell/places.ts), drawn in its pane with the props it had as a page
  const inSettings = (id: string) => {
    if (id === 'keys') return <Keys view={keys} now={now} onChanged={readKeys} />;
    if (id === 'agents')
      return (
        <Agents view={agents} now={now} onChanged={readAgents} onDescribe={words => ask(describeRequest(words))} />
      );
    const item = listViews().find(view => view.id === id);
    return item ? (
      <item.Component
        active
        go={setTab}
        ask={ask}
        startChat={startChat}
        openChat={WINDOW_CHAT ? undefined : openChat}
        model={homeModel}
        workspace={workspaces.current?.id ?? null}
      />
    ) : null;
  };

  return (
    <div className="app" data-narrow={narrow || undefined}>
      {narrow ? null : (
        <WorkspaceRail
          view={tab}
          items={workspaces.items}
          current={workspaces.current}
          toPlace={workspaces.toPlace}
          onChoose={chooseWorkspace}
          onView={setTab}
          homeCount={
            (listViews()
              .find(item => item.id === 'inbox')
              ?.count?.() ?? 0) +
            waiting +
            agentsWaiting
          }
        />
      )}
      <Rail
        workspace={workspaces.current?.name ?? null}
        onFold={toggleRail}
        view={tab}
        onView={setTab}
        // Keys and Agents are Settings panes now: what waits for him there shows on the Settings row
        counts={{ settings: waiting + agentsWaiting }}
        brain={brain}
        collapsed={collapsed && !narrow}
        open={drawer}
        onNewChat={() => {
          chats.startNew();
          setTab('chat');
        }}
      />
      {drawer ? <div className="scrim" aria-hidden onClick={() => setDrawer(false)} /> : null}
      <section className="pane">
        <header className="pane-top">
          {/* The open tree has its own fold button: this one shows only when the tree is folded or a drawer */}
          {narrow || collapsed ? (
            <button
              type="button"
              className="icon rail-toggle"
              aria-label={narrow ? 'Show the menu' : 'Unfold the sidebar'}
              aria-expanded={narrow ? drawer : false}
              onClick={toggleRail}>
              <Icon icon={PanelLeft} />
            </button>
          ) : null}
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
          {/* A tab of Knowledge is titled Knowledge: the page names itself under the tabs */}
          <h1>{viewTitle(placeOf(face))}</h1>
          {/* On every page: she keeps speaking when he moves away from the chat */}
          <Player voice={voice} />
          <Captions voice={voice} />
          {face !== 'chat' && (chat.working || talk.on) ? (
            <button
              type="button"
              className="ghost small working-pill"
              data-testid="working-pill"
              onClick={() => setTab('chat')}
              title="Back to the chat">
              <span className="orb orb-small" aria-hidden />
              {workingLine(talk.on, chat.working)}
            </button>
          ) : null}
        </header>
        <RestartBanner />
        <DangerBanner />

        {tab === 'settings' ? (
          <div className="settings-overlay">
            <button
              type="button"
              className="settings-backdrop"
              aria-label="Close Settings"
              tabIndex={-1}
              onClick={closeSettings}
            />
            <div className="settings-sheet" role="dialog" aria-modal="true" aria-label="Settings">
              <SettingsPage
                pane={settingsPane}
                onPane={setSettingsPane}
                look={settings}
                onLook={changeLook}
                brain={brain}
                model={model}
                onModelChanged={readModel}
                onClose={closeSettings}
                renderView={inSettings}
              />
            </div>
          </div>
        ) : null}
        {hubTabs(face) ? (
          <nav className="wsv-tabs hub-tabs" aria-label={viewTitle(face)}>
            {hubTabs(face)!.map(item => (
              <button
                key={item.id}
                type="button"
                className="ghost"
                aria-current={item.id === face ? 'page' : undefined}
                onClick={() => setTab(item.id)}>
                {item.label}
              </button>
            ))}
          </nav>
        ) : null}
        {/* Feature views stay mounted once opened, so they keep their place; only the shown one reads often */}
        {listViews()
          .filter(item => item.id === tab || opened.has(item.id))
          .map(item => (
            <div key={item.id} className="view" hidden={item.id !== face}>
              <item.Component
                active={item.id === tab}
                go={setTab}
                ask={ask}
                startChat={startChat}
                openChat={WINDOW_CHAT ? undefined : openChat}
                model={homeModel}
                workspace={workspaces.current?.id ?? null}
              />
            </div>
          ))}
        {firstRun && face === 'chat' ? (
          <div className="settings-view ready-view">
            <Ready brain={brain} first onDone={() => setFirstRun(false)} onSettings={toModel} />
          </div>
        ) : null}
        <div className="chat-wrap" hidden={face !== 'chat' || firstRun}>
          {sides.listPane || sides.listDrawer ? (
            <ChatList
              chats={chats}
              currentId={chat.chatId}
              searchRef={searchRef}
              workspace={workspaces.current}
              drawer={sides.listDrawer}
            />
          ) : null}
          {sides.listDrawer || sides.contextDrawer ? (
            <div className="chat-scrim" aria-hidden onClick={() => setChatDrawer(null)} />
          ) : null}
          <div className="chat-col">
            <ChatTop
              chatId={chat.chatId}
              chats={chats}
              model={model}
              listOpen={sides.listPane || sides.listDrawer}
              onToggleList={toggleList}
              hasMessages={chat.lines.some(line => line.mid !== undefined)}
              busy={chat.working}
              contextOpen={sides.contextPane || sides.contextDrawer}
              onToggleContext={narrow ? undefined : toggleContext}
              workspaces={workspaces.items}
              hasContext={!contextEmpty(context)}
            />
            {chats.problem ? (
              <div className="note note-error chat-problem" role="alert">
                {chats.problem}{' '}
                <button type="button" className="ghost small" onClick={chats.clearProblem}>
                  OK
                </button>
              </div>
            ) : null}
            <main className="chat" aria-live="polite">
              {chat.lines.length === 0 ? (
                <div className="empty chat-empty">
                  <span className="orb orb-hero" aria-hidden />
                  <p className="chat-empty-hello">{greeting(new Date().getHours())}</p>
                  <h1>What can I do for you?</h1>
                  <p>Ask anything. I work on this Mac, and use your browser when a task needs a web page.</p>
                  {needsModel ? (
                    <p className="muted">
                      Set the model I think with below, and I answer here even with the browser closed.
                    </p>
                  ) : (
                    <ul className="starters" aria-label="Ideas to start with">
                      {STARTERS.map(starter => (
                        <li key={starter.title}>
                          <button
                            type="button"
                            className="starter"
                            onClick={() => {
                              setDraft(starter.words);
                              requestAnimationFrame(() => {
                                const box = composerRef.current;
                                box?.focus();
                                box?.setSelectionRange(starter.words.length, starter.words.length);
                              });
                            }}>
                            <Icon icon={starter.icon} />
                            <span>{starter.title}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : (
                withBrowserCards(groupHelperRows(chatRows(chat.lines, chats.requests)), browserEnded).map(
                  (row, at, rows) => {
                    if (row.kind === 'browser') return <BrowserEndedCard key={row.ended.id} ended={row.ended} />;
                    if (row.kind === 'helpers') {
                      return (
                        <details key={`helpers-${row.rows[0].line.id}`} className="helper-group">
                          <summary>Received {row.rows.length} messages from helpers</summary>
                          {row.rows.map(item => (
                            <Message
                              key={lineKey(item.index, item.line)}
                              line={item.line}
                              voice={voice}
                              speakKey={lineKey(item.index, item.line)}
                              busy={chat.working}
                              canAskAgain={false}
                              latest={false}
                              onEdit={() => undefined}
                              onAskAgain={askAgain}
                              onBranch={() => undefined}
                              onRetry={retry}
                            />
                          ))}
                        </details>
                      );
                    }
                    if (row.kind === 'request' && row.request.kind === 'question') {
                      return (
                        <QuestionCard key={row.request.id} request={row.request} onAnswer={chats.answerQuestion} />
                      );
                    }
                    if (row.kind === 'request') {
                      return (
                        <AskCard
                          key={row.request.id}
                          request={row.request}
                          onAnswer={chats.answer}
                          // Keys only while the chat is the page he sees
                          shortcut={row.request.id === newestOpen && tab === 'chat' && !firstRun}
                          // Only on the last thing in the chat: once he has said anything after it, it is history
                          onAskAgain={chat.working || at !== rows.length - 1 ? undefined : text => void send(text)}
                        />
                      );
                    }
                    const { line, index } = row;
                    return (
                      <Message
                        key={lineKey(index, line)}
                        line={line}
                        voice={voice}
                        speakKey={lineKey(index, line)}
                        busy={chat.working}
                        canAskAgain={line.role === 'ava' && line.mid !== undefined && index === chat.lines.length - 1}
                        latest={line.role === 'ava' && index === lastAvaIndex && !chat.working}
                        onEdit={(you, words) => {
                          if (you.mid !== undefined) void editResend(you.mid, words);
                        }}
                        onAskAgain={askAgain}
                        onBranch={branchLine => {
                          if (branchLine.mid !== undefined) void chats.branch(branchLine.mid);
                        }}
                        onRetry={retry}
                      />
                    );
                  },
                )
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
              <HelpersCard helpers={chats.helpers} actions={chats.helperActions} />
              <BrowserLive chatId={chat.chatId} working={chat.working} onEnded={setBrowserEnded} />
              {chat.working ? (
                <LiveTurn
                  live={chats.live}
                  waiting={Boolean(chats.asks?.length) || Boolean(chats.requests?.some(item => item.status === 'open'))}
                  onStop={stopAndKeep}
                />
              ) : null}
              <div ref={bottom} />
            </main>

            <footer
              className="composer"
              onDragOver={event => {
                if (event.dataTransfer.types.includes('Files')) event.preventDefault();
              }}
              onDrop={event => {
                if (!event.dataTransfer.files.length) return;
                event.preventDefault();
                void attach(event.dataTransfer.files);
              }}>
              {browserClosed ? (
                <div className="note note-hold">
                  Your browser is closed. Open it and I’ll answer; your message waits.
                </div>
              ) : null}
              <QueuedList
                items={queue}
                working={chat.working}
                onEdit={editQueued}
                onRemove={item => setQueue(chat.chatId, items => removeQueued(items, item.id))}
                onSendNow={sendNow}
              />
              {chats.meta?.auto ? (
                <div className="auto-chip" role="status">
                  <Icon icon={Zap} size={13} />
                  <span>
                    <strong>Auto on</strong>: Ava won’t ask before steps in this chat. {AUTO_STILL_ASKS}
                  </span>
                  <span className="composer-gap" />
                  <button type="button" className="ghost small" onClick={() => void chats.setAuto(false)}>
                    Turn off
                  </button>
                </div>
              ) : null}
              {attachments.length ? (
                <div className="attach-row">
                  {attachments.map((file, index) => (
                    <span key={`${file.name}-${index}`} className="attach-chip">
                      {file.kind === 'image' ? '🖼' : '📄'} {file.name}{' '}
                      <span className="muted">{sizeLabel(file.size)}</span>
                      <button
                        type="button"
                        className="ghost small"
                        aria-label={`Remove ${file.name}`}
                        onClick={() => setAttachments(current => current.filter((_, at) => at !== index))}>
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}
              {attachNote ? <div className="note note-info">{attachNote}</div> : null}
              <TalkNote talk={talk} />
              <ListenNotes voiceIn={voiceIn} />
              <form
                onSubmit={event => {
                  event.preventDefault();
                  void send();
                }}>
                <input
                  ref={filePicker}
                  type="file"
                  multiple
                  hidden
                  onChange={event => {
                    if (event.target.files?.length) void attach(event.target.files);
                    event.target.value = '';
                  }}
                />
                <textarea
                  ref={composerRef}
                  aria-label="Message Ava"
                  placeholder={chat.working ? 'Type ahead. It goes when Ava is done' : 'Message Ava'}
                  value={draft}
                  rows={2}
                  onPaste={event => {
                    const files = Array.from(event.clipboardData.files);
                    if (!files.length) return;
                    event.preventDefault();
                    void attach(files);
                  }}
                  onChange={event => {
                    setDraft(event.target.value);
                    if (!event.target.value.trim()) spokenDraft.current = false;
                  }}
                  onKeyDown={event => {
                    if (event.key === 'ArrowUp' && !draft && queue.length) {
                      // ↑ in an empty box brings back the newest waiting message, as in Claude Code
                      event.preventDefault();
                      editQueued(queue[queue.length - 1]);
                      return;
                    }
                    if (event.key === 'ArrowUp' && !draft && !chat.working) {
                      // ↑ in an empty box edits his last message, as in Claude Code
                      const last = lastEditable(chatRef.current);
                      if (last) {
                        event.preventDefault();
                        setDraft(last.text);
                        setEditingMid(last.mid ?? null);
                      }
                    }
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault();
                      if (editingMid !== null && draft.trim()) {
                        const mid = editingMid;
                        setEditingMid(null);
                        const words = draft.trim();
                        setDraft('');
                        void editResend(mid, words);
                        return;
                      }
                      if (listening) void voiceIn.finish(true);
                      // While his words are being written down, Enter waits for them
                      else if (voiceIn.status !== 'writing') void send();
                    }
                  }}
                />
                <div className="composer-tools">
                  <button
                    type="button"
                    className="ghost attach-button"
                    aria-label="Attach a file or picture"
                    data-tip="Attach a file or picture"
                    title="Attach a file or picture (or paste one)"
                    onClick={() => filePicker.current?.click()}>
                    <Icon icon={Paperclip} />
                  </button>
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
                  <span className="composer-gap" />
                  {chat.working && !draft.trim() && !attachments.length ? (
                    <button
                      type="button"
                      className="primary send-button"
                      onClick={stopAndKeep}
                      aria-label="Stop"
                      data-tip="Stop (Escape)">
                      <Icon icon={Square} size={15} />
                    </button>
                  ) : (
                    <button
                      type="submit"
                      className="primary send-button"
                      aria-label={chat.working ? 'Send when Ava is done' : 'Send'}
                      data-tip={chat.working ? 'Send when Ava is done (Enter)' : 'Send (Enter)'}
                      disabled={(!draft.trim() && !attachments.length) || listening}>
                      <Icon icon={ArrowUp} size={18} />
                    </button>
                  )}
                </div>
              </form>
              {editingMid !== null ? (
                <p className="muted small-print">
                  Editing your last message: Enter sends it again and removes what came after.{' '}
                  <button
                    type="button"
                    className="ghost small"
                    onClick={() => {
                      setEditingMid(null);
                      setDraft('');
                    }}>
                    Cancel
                  </button>
                </p>
              ) : null}
            </footer>
          </div>
          {(sides.contextPane || sides.contextDrawer) && !narrow ? (
            <ContextPane context={context} drawer={sides.contextDrawer} />
          ) : null}
        </div>
      </section>
    </div>
  );
}
