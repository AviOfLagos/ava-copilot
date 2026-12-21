import { createStorage } from '@extension/storage/lib/base/base';
import { StorageEnum } from '@extension/storage/lib/base/enums';
import type { WhatsAppStatus } from '@src/shared/lib/protocol/companion';
import type { NoticeKind } from '../notices';
import type { ReplyMode } from './reply-mode';
import type { PendingTaskMessage } from './task-desk';

/**
 * Ava on WhatsApp, in the extension: what the user chose (which moments Ava messages him about, quiet hours) and
 * where the conversation stands (the day's chat, what was answered). Nothing secret: the code to scan is never
 * stored, and the messages themselves live in the chat like any other.
 */

export interface WhatsAppRemoteSettings {
  // Which moments she messages him about first
  notify: Record<NoticeKind, boolean>;
  // No messages first in this window ("HH:MM", may wrap past midnight); approvals still go
  quietStart: string;
  quietEnd: string;
  // Answer a voice note with a voice note in her voice; and typed messages too
  voiceReplies: boolean;
  voiceForText: boolean;
}

export const DEFAULT_WHATSAPP_REMOTE_SETTINGS: WhatsAppRemoteSettings = {
  notify: { approval: true, meeting: true, brief: true, routine: true, tasks: true },
  quietStart: '22:00',
  quietEnd: '07:00',
  voiceReplies: true,
  voiceForText: false,
};

/** What an answer on its way was doing when last heard of (#41). */
export type AnswerPhase = 'voice_making' | 'voice_sending' | 'text_sending';

/** An answer being sent, so one a stopped background left halfway can still go, once. */
export interface InFlightAnswer {
  threadId: string;
  seq: number;
  replyTo: string | null;
  at: number;
  // Its key with Ava Brain (#41): every try at it goes under this, so one that already went is not sent again.
  // Absent in one an older build left: the key of threadId and seq is used
  key?: string;
  // Written before each step, so a restart can say what it stopped
  phase?: AnswerPhase;
  phaseAt?: number;
  // It was meant as a voice note: after one that went, its words still follow when they hold a link
  spoken?: boolean;
  // The voice note went (Ava Brain said so)
  voiceSent?: boolean;
  // A notice in place of an answer (the chat stopped, or waits for his click): its own words
  text?: string;
}

export interface WhatsAppRemoteState {
  // The last status Ava Brain gave, without the code to scan
  status: WhatsAppStatus | null;
  checkedAt: number | null;
  // The chat WhatsApp messages go to: one a day
  threadId: string | null;
  threadDay: string | null;
  // The owner message the running turn answers, so the answer goes back to his chat
  replyTo: string | null;
  // The newest message of each chat already sent back
  repliedSeq: Record<string, number>;
  // The pending request he was already told about while a new message waited
  waitingTold: string | null;
  // Documents he sent lately, saved in the knowledge base: a later "that document" means one of these
  recentDocuments: { id: string; title: string; at: number }[];
  // The running turn answers a voice note (so the answer may be one too), and quotes what it answers (he wrote
  // more than once)
  replyVoice: boolean;
  quoteReply: boolean;
  // The message that got her 👍 when the work took a while: it gets ✅ when the answer goes
  acknowledged: string | null;
  inFlight: InFlightAnswer | null;
  // Task lists that waited for quiet hours to end: ids and titles only (./task-desk.ts)
  taskOutbox: PendingTaskMessage[];
  // How he asked to be answered ("reply with voice notes", "answer in text"); null: the settings decide (#203).
  // His chat is the one WhatsApp chat Ava answers; per person once others can talk to her (#205)
  replyMode: ReplyMode | null;
}

export const DEFAULT_WHATSAPP_REMOTE_STATE: WhatsAppRemoteState = {
  status: null,
  checkedAt: null,
  threadId: null,
  threadDay: null,
  replyTo: null,
  repliedSeq: {},
  waitingTold: null,
  recentDocuments: [],
  replyVoice: false,
  quoteReply: false,
  acknowledged: null,
  inFlight: null,
  taskOutbox: [],
  replyMode: null,
};

const settingsStorage = createStorage<WhatsAppRemoteSettings>(
  'whatsapp-remote-settings',
  DEFAULT_WHATSAPP_REMOTE_SETTINGS,
  { storageEnum: StorageEnum.Local, liveUpdate: true },
);

const stateStorage = createStorage<WhatsAppRemoteState>('whatsapp-remote-state', DEFAULT_WHATSAPP_REMOTE_STATE, {
  storageEnum: StorageEnum.Local,
  liveUpdate: true,
});

export const whatsappRemoteSettingsStore = {
  ...settingsStorage,
  async getSettings(): Promise<WhatsAppRemoteSettings> {
    const saved = (await settingsStorage.get()) ?? DEFAULT_WHATSAPP_REMOTE_SETTINGS;
    return {
      ...DEFAULT_WHATSAPP_REMOTE_SETTINGS,
      ...saved,
      notify: { ...DEFAULT_WHATSAPP_REMOTE_SETTINGS.notify, ...saved.notify },
    };
  },
  async update(changes: Partial<WhatsAppRemoteSettings>): Promise<WhatsAppRemoteSettings> {
    const next = { ...(await whatsappRemoteSettingsStore.getSettings()), ...changes };
    await settingsStorage.set(next);
    return next;
  },
};

export const whatsappRemoteStateStore = {
  ...stateStorage,
  async getState(): Promise<WhatsAppRemoteState> {
    return { ...DEFAULT_WHATSAPP_REMOTE_STATE, ...(await stateStorage.get()) };
  },
  async update(changes: Partial<WhatsAppRemoteState>): Promise<WhatsAppRemoteState> {
    const next = { ...(await whatsappRemoteStateStore.getState()), ...changes };
    await stateStorage.set(next);
    return next;
  },
};

export const HHMM = /^([01]?\d|2[0-3]):[0-5]\d$/;
