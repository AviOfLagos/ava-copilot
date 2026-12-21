// Ava on WhatsApp (through Ava Brain) registers its commands, poll job, chat hooks and notice sink here
// (see ../registry and ../jobs/runner). Plan A, Ava inside the user's WhatsApp Web tab, is ../whatsapp.
import { z } from 'zod';
import { t } from '@extension/i18n';
import { db, onceKey, onceStore, taskListStore, taskStore, threadStore, workspaceStore } from '@extension/storage';
import type { OnceStep } from '@extension/storage';
import type { MeetingRecord, ThreadRecord } from '@extension/storage';
import { toAppError } from '@extension/shared';
import { WHATSAPP_NUMBER } from '@src/shared/lib/protocol/companion';
import type { WhatsAppStatus } from '@src/shared/lib/protocol/companion';
import { companionClient } from '../companion/client';
import { brainSettingsStore } from '../companion/state';
import { jobs, registerJobHandler } from '../jobs/runner';
import { createLogger } from '../log';
import { digest } from '../once';
import { people } from '../people/people';
import { transcribeSpeech } from '../voice/dictation';
import { registerNoticeSink } from '../notices';
import { registerAgentAction, registerCommand, registerRecovery } from '../registry';
import { Action } from '../agent/actions/builder';
import { services } from '../registry/services';
import { WhatsAppBridge } from './bridge';
import { PICTURE_PROMPT, sendPictureAction, sendPictureActionSchema } from './picture';
import { FILE_PROMPT, sendFileAction, sendFileActionSchema } from './file';
import {
  whatsappFoldersRequestSchema,
  whatsappGroupAdminRequestSchema,
  whatsappGroupsRequestSchema,
  whatsappGuestsRequestSchema,
  whatsappJoinCodesRequestSchema,
} from '@src/shared/lib/protocol/companion';
import { GUESTS_PROMPT, guestsAction, guestsActionSchema } from './guest-action';
import { guestDesk } from './guests';
import { groupDesk } from './groups';
import { markTainted } from '../gate/taint';
import { OUTREACH_PROMPT, outreachAction, outreachActionSchema, outreachRelay } from './outreach';
import { digestWeek, GROUP_DIGEST_CRON, GROUP_DIGEST_JOB, GROUP_DIGEST_KEY, groupDigest } from './group-digest';
import { GROUPS_PROMPT, groupsAction, groupsActionSchema } from './group-action';
import { photoAttachment } from './media';
import { HHMM, whatsappRemoteSettingsStore, whatsappRemoteStateStore } from './state';
import { TaskDesk } from './task-desk';
import type { PendingTaskMessage } from './task-desk';
import { voiceNoteOf } from './voice-note';
import { addInboxItem } from '../inbox/store';
import { describeCut } from '../starts/log';
import { startLog } from '../starts/register';
import { reportAnswer } from '../followups/answers';
import { recordReport } from '../followups/report';
import { followUpsToday } from '../followups/today';

const logger = createLogger('WhatsAppRemote');

const POLL_JOB = 'whatsapp_remote_poll';
const POLL_KEY = 'whatsapp-remote:poll';
// Every minute, so a worker that slept picks up what came meanwhile
const POLL_CRON = '* * * * *';
// While the worker runs: every few seconds when linked
const POLL_MS = 5000;
// When not linked, the minute job is enough
const IDLE_RECHECK_MS = 60_000;
// Where a WhatsApp chat's own background tab starts
const START_URL = 'https://www.google.com/';

/** A background tab for the chat when its own is gone: never the tab the user is on, never an incognito window. */
async function ensureTab(thread: ThreadRecord): Promise<void> {
  for (const id of thread.boundTabIds ?? []) {
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (tab && !tab.incognito) return;
  }
  const window = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => undefined);
  let tabId: number | undefined;
  if (window?.id !== undefined && !window.incognito) {
    tabId = (await chrome.tabs.create({ url: START_URL, active: false, windowId: window.id })).id;
  } else {
    const created = await chrome.windows.create({ url: START_URL, focused: false });
    tabId = created?.tabs?.[0]?.id;
  }
  if (tabId === undefined) throw new Error(t('wava_error_noTab'));
  await threadStore.update(thread.id, { boundTabIds: [tabId], boundGroupId: null, boundUrl: START_URL });
}

/** The do-once step of one WhatsApp task message: its own task and chat, so no other message waits on it. */
async function onceStep(key: string): Promise<OnceStep> {
  return {
    taskId: key,
    threadId: key,
    what: 'whatsapp.send',
    target: await digest([key]),
    scope: 'whatsapp',
    label: 'WhatsApp task message',
  };
}

/** Tasks on WhatsApp (docs/pm-desk.md, Part 8): numbered lists, "done 2", reactions, the brief's open tasks. */
export const taskDesk = new TaskDesk({
  tasks: taskStore,
  lists: taskListStore,
  people,
  workspaces: () => workspaceStore.list(),
  send: async request => {
    const { messageId } = await companionClient.whatsappSend(request);
    return { messageId };
  },
  once: {
    begin: async key => (await onceStore.begin(await onceStep(key))).fresh,
    finish: async key => onceStore.finish(onceKey(await onceStep(key)), 'sent'),
    fail: async key => onceStore.fail(onceKey(await onceStep(key)), 'not sent'),
  },
  requestIdOf: async key => `wa-tasks-${await digest([key])}`,
  settings: () => whatsappRemoteSettingsStore.getSettings(),
  outbox: {
    get: async () => (await whatsappRemoteStateStore.getState()).taskOutbox ?? [],
    set: async items => {
      await whatsappRemoteStateStore.update({ taskOutbox: items });
    },
  },
  // Today's follow-ups (#111, docs/pm-desk.md Part 9.2): the same five the brief and the Inbox show
  followUpsToday: async () => (await followUpsToday()).map(item => item.task),
  // "ada says the deck is with design, ready thursday": her update, and the follow-up clock restarted (#111)
  report: async input =>
    reportAnswer(
      await recordReport({
        personId: input.personId,
        words: input.words,
        source: { kind: 'whatsapp', id: input.messageId },
        at: input.at,
      }),
      Date.now(),
    ),
  now: Date.now,
  warn: (message, error) => logger.warning(message, toAppError(error).kind),
});

/**
 * HOOK (#108): one person's tasks after a call, as a numbered message he can forward. Waits out quiet hours and goes
 * once per key; returns what happened (see TaskDesk.sendTaskList).
 */
export function sendPersonTaskList(input: {
  key: string;
  name: string;
  taskIds: string[];
  note?: string;
  links?: string[];
}) {
  return taskDesk.sendTaskList({
    key: input.key,
    title: t('wava_tasks_listTitleFor', [input.name]),
    taskIds: input.taskIds,
    ...(input.note ? { note: input.note } : {}),
    ...(input.links?.length ? { links: input.links } : {}),
    hint: false,
  } satisfies Omit<PendingTaskMessage, 'at'>);
}

export const whatsappBridge = new WhatsAppBridge({
  inbox: () => companionClient.whatsappInbox(),
  ack: async ids => {
    if (ids.length) await companionClient.whatsappAck(ids);
  },
  send: async request => {
    const { duplicate } = await companionClient.whatsappSend({ requestId: crypto.randomUUID(), ...request });
    return { duplicate };
  },
  taskCommand: (message, words) => taskDesk.handle(message, words),
  taskReaction: reaction => taskDesk.reaction(reaction),
  sendBrief: (text, key) => taskDesk.sendBrief(text, key),
  sendVoice: async request => {
    await companionClient.whatsappVoice({ requestId: crypto.randomUUID(), ...request });
  },
  presence: async (state, replyTo) => {
    await companionClient.whatsappPresence({ state, ...(replyTo ? { replyTo } : {}) });
  },
  react: async request => {
    await companionClient.whatsappReact({ requestId: crypto.randomUUID(), ...request });
  },
  revise: async request => {
    await companionClient.whatsappRevise({ requestId: crypto.randomUUID(), ...request });
  },
  voiceNote: (spoken, thread) => voiceNoteOf(spoken, thread),
  later: (run, ms) => void setTimeout(run, ms),
  getThread: id => threadStore.get(id),
  createThread: fields => threadStore.create(fields),
  messages: id => threadStore.messages(id),
  ensureTab,
  startTurn: async (threadId, turn) => {
    await services().threads.send({
      threadId,
      text: turn.text,
      origin: 'whatsapp',
      attachments: turn.attachments,
      context: turn.context,
    });
  },
  media: request => companionClient.whatsappMedia(request),
  transcribe: (base64, mediaType) => transcribeSpeech(base64, mediaType),
  toAttachment: photo => photoAttachment(photo),
  markOutside: (threadId, reason) => markTainted(threadId, reason),
  saveDocument: async doc => {
    await services().kb.saveDocument(doc);
  },
  getState: () => whatsappRemoteStateStore.getState(),
  updateState: changes => whatsappRemoteStateStore.update(changes),
  settings: () => whatsappRemoteSettingsStore.getSettings(),
  now: Date.now,
  warn: (message, error) => logger.warning(message, toAppError(error).kind),
  stopped: ({ phase, ms }) => {
    void startLog
      .cut('a WhatsApp answer', phase, ms)
      .then(entry => entry && logger.warning(describeCut(entry)))
      .catch(() => {});
  },
  dropped: async ({ threadId }) => {
    await addInboxItem({
      source: 'whatsapp',
      externalId: `dropped:${threadId}`,
      kind: 'alert',
      title: 'An answer did not reach WhatsApp',
      body: 'WhatsApp was not linked for a day, so it was not sent. It is still in the chat in Ava.',
      priority: 'low',
    });
  },
});

/** Polls Ava Brain when it is paired: always on the minute job, every few seconds while linked. */
async function tick(fromJob: boolean): Promise<void> {
  if (!(await brainSettingsStore.getSettings()).paired) return;
  if (!fromJob) {
    const state = await whatsappRemoteStateStore.getState();
    const linked = state.status?.state === 'linked';
    if (!linked && Date.now() - (state.checkedAt ?? 0) < IDLE_RECHECK_MS) return;
  }
  await whatsappBridge.poll().catch(error => {
    const appError = toAppError(error);
    // Ava Brain closed or not linked: the next tick tries again
    if (appError.kind !== 'network') logger.warning(`WhatsApp poll failed (${appError.kind})`);
  });
  // Task lists held for quiet hours go once they are over
  if ((await whatsappRemoteStateStore.getState()).status?.state === 'linked') {
    // Guests are answered apart from his chat, words only (#205); an older Ava Brain has no guests
    await guestDesk.poll().catch(error => {
      const kind = toAppError(error).kind;
      if (kind !== 'network' && kind !== 'not_found') logger.warning(`WhatsApp guests not answered (${kind})`);
    });
    await groupDesk.poll().catch(error => {
      const kind = toAppError(error).kind;
      if (kind !== 'network' && kind !== 'not_found') logger.warning(`WhatsApp groups not answered (${kind})`);
    });
    // What people Ava wrote to for him wrote back (#206): passed on to him, never answered
    await outreachRelay.poll().catch(error => {
      const kind = toAppError(error).kind;
      if (kind !== 'network' && kind !== 'not_found') logger.warning(`WhatsApp replies not passed on (${kind})`);
    });
    await taskDesk.flush().catch(error => logger.warning(`WhatsApp task lists not sent (${toAppError(error).kind})`));
  }
}

setInterval(() => void tick(false), POLL_MS);

registerJobHandler(POLL_JOB, async () => {
  await tick(true);
});

registerRecovery('whatsapp-remote', async () => {
  await jobs.schedule({ kind: POLL_JOB, key: POLL_KEY, cron: POLL_CRON, catchUpMs: 60_000 });
  await jobs.schedule({
    kind: GROUP_DIGEST_JOB,
    key: GROUP_DIGEST_KEY,
    cron: GROUP_DIGEST_CRON,
    catchUpMs: 6 * 3600_000,
  });
  void taskListStore.prune().catch(() => {});
  if ((await brainSettingsStore.getSettings()).paired) {
    void pushQuietHours().catch(() => {});
    void whatsappBridge.resume().catch(error => logger.warning('A WhatsApp answer could not be resumed', error));
  }
  void tick(true);
});

// Chats and meetings change inside Dexie transactions: the follow-up runs after the write
db.threads.hook('updating', (changes: Partial<ThreadRecord>, _key, before: ThreadRecord) => {
  if (!changes.status) return;
  setTimeout(() => {
    void whatsappBridge
      .onThreadUpdate(before, changes)
      .then(() => {
        // Messages that came while the chat was busy go in now
        if (before.origin === 'whatsapp' && changes.status === 'idle') void tick(true);
      })
      .catch(error => logger.warning('WhatsApp chat follow-up failed', error));
  });
});
db.meetings.hook('updating', (changes: Partial<MeetingRecord>, _key, before: MeetingRecord) => {
  if (changes.status !== 'done') return;
  setTimeout(() => {
    void whatsappBridge.onMeetingUpdate(before, changes).catch(() => {});
  });
});

registerNoticeSink('whatsapp', notice => whatsappBridge.notice(notice));

// ── Panel commands ──

function command<S extends z.ZodType>(
  type: string,
  schema: S,
  run: (input: z.infer<S>) => Promise<Record<string, unknown> | void>,
): void {
  registerCommand(type, schema, async (input, context) => {
    try {
      const result = (await run(input)) ?? {};
      context.reply({ type: 'wava_ok', requestId: context.requestId, ...result });
    } catch (error) {
      const appError = toAppError(error);
      logger.warning(`${type} failed (${appError.kind})`);
      context.reply({ type: 'error', requestId: context.requestId, error: appError.message });
    }
  });
}

/** The status for the panel: the code to scan goes only in the reply, never in storage. */
async function withStatus(call: Promise<{ status: WhatsAppStatus }>) {
  const { status } = await call;
  await whatsappRemoteStateStore.update({ status: { ...status, qr: null }, checkedAt: Date.now() });
  return { status, settings: await whatsappRemoteSettingsStore.getSettings() };
}

/** Tells Ava Brain the quiet hours, so it holds to them whatever the extension does. */
async function pushQuietHours(): Promise<void> {
  const { quietStart, quietEnd } = await whatsappRemoteSettingsStore.getSettings();
  await companionClient.whatsappSetQuiet({ quietStart, quietEnd });
}

command('wava_status', z.object({}), () => withStatus(companionClient.whatsappStatus()));
command('wava_link', z.object({}), async () => {
  await pushQuietHours().catch(() => {});
  return withStatus(companionClient.whatsappLink());
});
command('wava_unlink', z.object({}), async () => {
  const result = await withStatus(companionClient.whatsappUnlink());
  await whatsappRemoteStateStore.update({ replyTo: null, waitingTold: null, inFlight: null, replyMode: null });
  return result;
});
command('wava_connect', z.object({}), () => withStatus(companionClient.whatsappConnect()));
command('wava_restart', z.object({}), () => withStatus(companionClient.whatsappRestart()));
command('wava_owner', z.object({ number: z.string().regex(WHATSAPP_NUMBER).nullable() }), ({ number }) =>
  withStatus(companionClient.whatsappSetOwner(number)),
);
command(
  'wava_settings',
  z.object({
    notify: z
      .object({
        approval: z.boolean(),
        meeting: z.boolean(),
        brief: z.boolean(),
        routine: z.boolean(),
        tasks: z.boolean(),
      })
      .partial()
      .optional(),
    quietStart: z.string().regex(HHMM).optional(),
    quietEnd: z.string().regex(HHMM).optional(),
    voiceReplies: z.boolean().optional(),
    voiceForText: z.boolean().optional(),
  }),
  async ({ notify, quietStart, quietEnd, voiceReplies, voiceForText }) => {
    const current = await whatsappRemoteSettingsStore.getSettings();
    const settings = await whatsappRemoteSettingsStore.update({
      notify: { ...current.notify, ...notify },
      ...(quietStart ? { quietStart } : {}),
      ...(quietEnd ? { quietEnd } : {}),
      ...(voiceReplies === undefined ? {} : { voiceReplies }),
      ...(voiceForText === undefined ? {} : { voiceForText }),
    });
    if (quietStart || quietEnd) await pushQuietHours();
    return { settings };
  },
);
command('wava_test', z.object({}), async () => {
  const { status } = await companionClient.whatsappSend({
    requestId: crypto.randomUUID(),
    text: t('wava_test_message'),
    kind: 'reply',
  });
  await whatsappRemoteStateStore.update({ status: { ...status, qr: null }, checkedAt: Date.now() });
});

// A picture to him on WhatsApp (#204): offered in WhatsApp chats only (tools/channels.ts)
registerAgentAction({
  prompt: PICTURE_PROMPT,
  create: context =>
    new Action(
      (input: z.infer<typeof sendPictureActionSchema.schema>) => sendPictureAction(context, input),
      sendPictureActionSchema,
    ),
});

// A file from his Mac (#204): offered in WhatsApp chats only
registerAgentAction({
  prompt: FILE_PROMPT,
  create: context =>
    new Action(
      (input: z.infer<typeof sendFileActionSchema.schema>) => sendFileAction(context, input),
      sendFileActionSchema,
    ),
});

// The folders he shares, from the WhatsApp settings only: no agent action can add one
command('wava_folders', whatsappFoldersRequestSchema, async request => ({
  folders: (await companionClient.whatsappFolders(request)).folders,
}));

// People he lets talk to Ava (#205): codes and guests from the WhatsApp settings; his chat can only narrow it
registerAgentAction({
  prompt: GUESTS_PROMPT,
  create: context =>
    new Action((input: z.infer<typeof guestsActionSchema.schema>) => guestsAction(context, input), guestsActionSchema),
});

command('wava_guests', whatsappGuestsRequestSchema, async request => {
  const { guests } = await companionClient.whatsappGuests(request);
  if (request.guestId && request.action !== 'list' && request.action !== 'resume') guestDesk.forget(request.guestId);
  return { guests };
});

// Groups (#20): turned on only from the WhatsApp settings; his chat can list them and turn one off
registerAgentAction({
  prompt: GROUPS_PROMPT,
  create: context =>
    new Action((input: z.infer<typeof groupsActionSchema.schema>) => groupsAction(context, input), groupsActionSchema),
});

command('wava_groups', whatsappGroupsRequestSchema, async request => {
  const { groups } = await companionClient.whatsappGroups(request);
  if (request.groupId && request.action === 'off') groupDesk.forget(request.groupId);
  return { groups };
});

// Someone else, on his say-so (#206): his click on the card, or a rule he made for that person on one
registerAgentAction({
  prompt: OUTREACH_PROMPT,
  create: context =>
    new Action(
      (input: z.infer<typeof outreachActionSchema.schema>) => outreachAction(context, input),
      outreachActionSchema,
    ),
});

// His click in the Groups settings only: no agent action reaches these
const groupAdminCommandSchema = whatsappGroupAdminRequestSchema.omit({ requestId: true });
command('wava_group_admin', groupAdminCommandSchema, async request => {
  const reply = await companionClient.whatsappGroupAdmin({ requestId: crypto.randomUUID(), ...request });
  if (request.groupId && request.action === 'leave') groupDesk.forget(request.groupId);
  return { groups: reply.groups, ...(reply.members ? { members: reply.members } : {}) };
});

// Monday's digest of the groups Ava is on in: counts only
registerJobHandler(GROUP_DIGEST_JOB, async () => {
  if (!(await brainSettingsStore.getSettings()).paired) return;
  if ((await whatsappRemoteStateStore.getState()).status?.state !== 'linked') return;
  const now = Date.now();
  const text = groupDigest((await companionClient.whatsappGroups({ action: 'list' })).groups, now);
  // One id per week: a retry after a send that timed out is the same send, never a second digest
  if (text) await companionClient.whatsappSend({ requestId: `group-digest-${digestWeek(now)}`, text, kind: 'brief' });
});

command('wava_join_codes', whatsappJoinCodesRequestSchema, async request => ({
  codes: (await companionClient.whatsappJoinCodes(request)).codes,
}));
