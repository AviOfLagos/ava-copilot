import type { OpenTarget } from './targets';
import type { TextSizeChange } from './text-size';
import type { AppearanceSettingsConfig } from '@appearance';
import type {
  AssistantModel,
  DesktopAgentCommandRequest,
  DesktopAgentsView,
  DesktopReply,
  KeysView,
  ListenModelId,
  ModelStatusReply,
} from '@protocol';
import type { FolderId, ReadyView } from '../main/ready';
import type { StartupView } from '../main/startup';
import type { UpdateView } from '../main/update-rules';
import type { LiveEvent, LiveStartOptions } from './live';

/** What the window may ask the main process for (src/main/preload.ts exposes exactly these as `window.ava`). */

export type BrainView =
  | { state: 'off'; message: string }
  | {
      state: 'on';
      version: string;
      browserOpen: boolean;
      whatsapp: string;
      queued: number;
      // Ava Brain answers the chat itself (a model is set on this Mac): the browser is needed only for pages
      assistantReady: boolean;
    };

/** Keeping Ava on (src/main/keep-running.ts). */
export interface KeepRunningView {
  // A newer Ava.app was installed while this one runs: "Restart to update"
  newBuild: boolean;
  watcher: { state: 'running' | 'not-running' | 'none'; seenAt: number | null };
}

export interface StayAwakeView {
  on: boolean;
  hold: boolean;
  line: string;
}

/** What a feature view's call gives back: Ava Brain's reply, or why there is none, in plain words. */
export type ViewReply = { ok: true; data: unknown } | { ok: false; message: string };

/** What macOS lets Ava use. 'granted' | 'denied' | 'not-determined' | 'restricted' | 'unknown'. */
export type MacPermission = 'microphone' | 'calendars' | 'screen' | 'accessibility';
export type MacPermissionState = 'granted' | 'denied' | 'not-determined' | 'restricted' | 'unknown';
export type MacPermissions = Record<Exclude<MacPermission, 'calendars'>, MacPermissionState>;

export interface AvaBridge {
  // A feature view's own Ava Brain route under /desktop/v1/ (docs/desktop-port.md)
  view: (path: string, body?: unknown) => Promise<ViewReply>;
  brainStatus: () => Promise<BrainView>;
  // The chat's words, sent to Ava Brain; false when Ava Brain could not take them
  send: (chatId: string, text: string) => Promise<{ ok: boolean; message?: string }>;
  // Answers after `after`; `restarted` when Ava Brain started again and numbers them from 1
  replies: (after: number) => Promise<{ replies: DesktopReply[]; restarted: boolean }>;
  // Where answers start for a window that just opened; null while Ava Brain cannot be asked
  startSeq: () => Promise<number | null>;
  appearance: () => Promise<AppearanceSettingsConfig>;
  setAppearance: (changes: Partial<AppearanceSettingsConfig>) => Promise<AppearanceSettingsConfig>;
  // Whether macOS is in dark mode now
  systemDark: () => Promise<boolean>;
  onSystemTheme: (listener: (dark: boolean) => void) => () => void;
  // ⌘=, ⌘− and ⌘0 from the menu bar, or a page zoom folded into Text size (shared/text-size.ts)
  onTextSize: (listener: (change: TextSizeChange) => void) => () => void;
  // The page zoom factor waiting to be folded into Text size, once; null when there is none
  takeZoomFold: () => Promise<number | null>;
  // Ava Keys (#61): null while Ava Brain cannot be asked
  keys: () => Promise<KeysView | null>;
  keysAnswer: (id: string, answer: 'done' | 'cant') => Promise<{ ok: boolean; message?: string }>;
  keysAgent: (name: string, off: boolean) => Promise<{ ok: boolean; message?: string }>;
  // The Agents screen (#38): null while Ava Brain cannot be asked
  agents: () => Promise<DesktopAgentsView | null>;
  // His click; `id` is the click's, to find how it went in the next read
  agentCommand: (
    command: Omit<DesktopAgentCommandRequest, 'requestId'>,
  ) => Promise<{ ok: boolean; id?: string; message?: string }>;
  // Ava's model on this Mac (D7a): null while Ava Brain cannot be asked. The key goes to the Keychain, never back
  model: () => Promise<ModelStatusReply | null>;
  setModel: (
    model: AssistantModel | null,
    key?: string,
  ) => Promise<{ ok: boolean; status?: ModelStatusReply; message?: string }>;
  // Ava.app's own updates (D8): what is installed, whether a newer one is out, his click to install it
  update: () => Promise<UpdateView>;
  updateCheck: () => Promise<UpdateView>;
  updateInstall: () => Promise<UpdateView>;
  updateAuto: (on: boolean) => Promise<UpdateView>;
  // "Get Ava ready" (§7.11): his folders (made on the way), the microphone, and whether he is past the screen
  ready: () => Promise<ReadyView>;
  // macOS's own microphone prompt; the answer it gave
  readyMicrophone: () => Promise<string>;
  readyShow: (id: FolderId) => Promise<void>;
  // Settings › Permissions (docs/desktop-chat-parity.md, PR 2): what macOS lets Ava use, and his click to fix one
  macPermissions: () => Promise<MacPermissions>;
  macPermissionFix: (which: MacPermission) => Promise<MacPermissions>;
  readyDone: () => Promise<ReadyView>;
  // Settings › Startup: open at login, and reopen if it stops without being quit
  startup: () => Promise<StartupView>;
  setStartup: (on: boolean) => Promise<StartupView>;
  // Keeping Ava on: a newer Ava.app installed beside this one, and whether its watcher runs
  keepRunning: () => Promise<KeepRunningView>;
  // Keeping the Mac awake while Ava works (#434): his switch, whether it holds now, and the line that says so
  stayAwake: () => Promise<StayAwakeView>;
  setStayAwake: (on: boolean) => Promise<StayAwakeView>;
  // Restarts Ava (and Ava Brain with it); a newer Ava.app on disk is the one that opens
  restart: () => Promise<void>;
  // His recorded words (16 kHz mono samples), written down by the Mac itself (V5), else the model in Ava Brain (V2)
  transcribe: (
    id: ListenModelId,
    language: string,
    samples: Float32Array,
  ) => Promise<{ ok: true; text: string } | { ok: false; message: string }>;
  // Whether the Mac itself can write down his language (docs/desktop-voice.md, V5): then no model is needed
  listenReady: (language: string) => Promise<boolean>;
  // Opens his browser (Brave, or Chrome when Brave is not installed), so Ava can use web pages again
  openBrowser: () => Promise<{ ok: boolean; message?: string }>;
  // One chat in a window of its own (#213); the window that has it already comes to the front
  openChatWindow: (chatId: string) => Promise<{ ok: boolean }>;
  // A chat's own window, if one is open: brought to the front, or closed (the chat was deleted). `ok` says it was open.
  chatWindow: (chatId: string, action: 'focus' | 'close') => Promise<{ ok: boolean }>;
  // Files or one folder he picks to add to his knowledge; empty when he cancels
  choosePaths: (kind: 'file' | 'folder') => Promise<string[]>;
  // One sentence of Ava's voice rendered by the Mac's own voices to a WAV file, which the window plays itself so the
  // echo canceller hears it (docs/desktop-voice.md). `voice` is the Mac voice's name, null for his language's default.
  speak: (
    text: string,
    voice: string | null,
    lang: string,
    rate: number,
  ) => Promise<{ ok: true; audio: Uint8Array } | { ok: false; message: string }>;
  // At his pause in Hands-free: how sure the end-of-turn model is that he finished (0 to 1), null when it cannot tell
  endOfTurn: (samples: Float32Array) => Promise<number | null>;
  // She was stopped: sentences of hers still being made are dropped, so the next answer starts at once
  speakStop: () => Promise<void>;
  // The live voice (V7): Gemini Live through the main process, with a one-use token from Ava Brain
  liveStart: (options: LiveStartOptions) => Promise<{ ok: true } | { ok: false; message: string }>;
  liveAudio: (samples: Float32Array) => void;
  liveToolResult: (id: string, result: { answer: string } | { error: string }) => void;
  liveStop: () => Promise<void>;
  onLive: (listener: (event: LiveEvent) => void) => () => void;
  // An ava:// link's item (targets.ts), sent when a link opens Ava; and bringing the window forward for a notification
  onOpenTarget: (listener: (target: OpenTarget) => void) => () => void;
  focusWindow: () => Promise<void>;
}

export const IPC = {
  openTarget: 'ava:open-target',
  takeOpenTarget: 'ava:take-open-target',
  focusWindow: 'ava:focus-window',
  brainStatus: 'ava:brain-status',
  send: 'ava:send',
  replies: 'ava:replies',
  startSeq: 'ava:start-seq',
  appearance: 'ava:appearance',
  setAppearance: 'ava:set-appearance',
  systemDark: 'ava:system-dark',
  systemTheme: 'ava:system-theme',
  textSize: 'ava:text-size',
  takeZoomFold: 'ava:take-zoom-fold',
  keys: 'ava:keys',
  keysAnswer: 'ava:keys-answer',
  keysAgent: 'ava:keys-agent',
  agents: 'ava:agents',
  agentCommand: 'ava:agent-command',
  model: 'ava:model',
  setModel: 'ava:set-model',
  view: 'ava:view',
  update: 'ava:update',
  updateCheck: 'ava:update-check',
  updateInstall: 'ava:update-install',
  updateAuto: 'ava:update-auto',
  ready: 'ava:ready',
  readyMicrophone: 'ava:ready-microphone',
  macPermissions: 'ava:mac-permissions',
  macPermissionFix: 'ava:mac-permission-fix',
  readyShow: 'ava:ready-show',
  readyDone: 'ava:ready-done',
  transcribe: 'ava:transcribe',
  listenReady: 'ava:listen-ready',
  speak: 'ava:speak',
  speakStop: 'ava:speak-stop',
  endOfTurn: 'ava:end-of-turn',
  liveStart: 'ava:live-start',
  liveAudio: 'ava:live-audio',
  liveToolResult: 'ava:live-tool-result',
  liveStop: 'ava:live-stop',
  liveEvent: 'ava:live-event',
  startup: 'ava:startup',
  setStartup: 'ava:set-startup',
  keepRunning: 'ava:keep-running',
  stayAwake: 'ava:stay-awake',
  setStayAwake: 'ava:set-stay-awake',
  restart: 'ava:restart',
  openBrowser: 'ava:open-browser',
  openChatWindow: 'ava:open-chat-window',
  chatWindow: 'ava:chat-window',
  choosePaths: 'ava:choose-paths',
} as const;
