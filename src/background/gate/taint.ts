import { threadStore } from '@extension/storage';
import type { ThreadRecord } from '@extension/storage';
import { UNTRUSTED_CONTENT_TAG_START } from '../agent/messages/utils';
import type { AgentContext } from '../agent/types';
import { createLogger } from '../log';
import { mayOfferRule, rulesMayAnswer } from './origins';

const logger = createLogger('Taint');

/**
 * Chats that read outside content in this background's lifetime. Held in memory too, so a write to the store that
 * fails, or is slow, never leaves the gates thinking the chat is clean (fail closed).
 */
const taintedNow = new Set<string>();

/** The chat as the gates must see it: marked in the store or in memory. */
export function withTaint<T extends Pick<ThreadRecord, 'id' | 'tainted'>>(thread: T): T {
  return taintedNow.has(thread.id) && thread.tainted !== true ? { ...thread, tainted: true } : thread;
}

/** For tests: forgets what this background remembers. */
export const forgetTaint = (): void => taintedNow.clear();

/**
 * Marks a chat as having read content from outside (a message, an email, a transcript, a connector's answer), for
 * good. The memory mark comes first and cannot fail; a failed write is logged and the chat still counts as tainted.
 * Pass the run's context to mark it too.
 */
export async function markTainted(
  threadId: string,
  reason: string,
  context?: Pick<AgentContext, 'tainted'>,
): Promise<void> {
  if (context) context.tainted = true;
  if (taintedNow.has(threadId)) return;
  taintedNow.add(threadId);
  try {
    const thread = await threadStore.get(threadId);
    if (!thread || thread.tainted === true) return;
    await threadStore.update(threadId, { tainted: true });
    logger.info(`Chat marked as having read outside content: ${reason}`);
  } catch (error) {
    logger.warning('Could not save that a chat read outside content; it stays marked in memory', error);
  }
}

/**
 * A page was shown to the model: the chat has read outside content, whoever started it. (Whether a rule may still
 * answer for a user's own chat is decided by kind, see `rulesMayAnswer`.)
 */
export async function markPageRead(threadId: string, context?: Pick<AgentContext, 'tainted'>): Promise<void> {
  await markTainted(threadId, 'page', context);
}

/**
 * Whether a saved "Allow every time" rule of this kind may answer for this task, and whether its card may offer
 * one. False for a run that read content from outside, by the policy in `rulesMayAnswer`; the card itself shows as
 * usual. A task a voice conversation started also answers to what that conversation read.
 */
export async function ruleMayAnswer(context: Pick<AgentContext, 'taskId'> & { tainted?: boolean }, kind?: string) {
  return (await ruleVerdict(context, kind)) === 'ok';
}

/** Why a rule may or may not answer for this task: 'tainted' (read outside content) or 'unknown' (chat not found). */
export async function ruleVerdict(
  context: Pick<AgentContext, 'taskId'> & { tainted?: boolean },
  kind?: string,
): Promise<'ok' | 'tainted' | 'unknown'> {
  const thread = await threadStore.get(context.taskId).catch(() => undefined);
  const seen = thread ? withTaint(context.tainted ? { ...thread, tainted: true } : thread) : thread;
  const why = (chat: typeof seen) => (!chat ? 'unknown' : 'tainted');
  if (!rulesMayAnswer(seen, kind)) return why(seen);
  if (thread?.voiceThreadId) {
    const voice = await threadStore.get(thread.voiceThreadId).catch(() => undefined);
    const seenVoice = voice ? withTaint(voice) : voice;
    return rulesMayAnswer(seenVoice, kind) ? 'ok' : why(seenVoice);
  }
  return 'ok';
}

/** Whether this task's card may offer "Allow every time" at all (see mayOfferRule): side panel chats only. */
export async function ruleMayBeOffered(context: Pick<AgentContext, 'taskId'>): Promise<boolean> {
  return mayOfferRule(await threadStore.get(context.taskId).catch(() => undefined));
}

/**
 * Whether a tool's result brought in text written by someone else. The flag (`ActionResult.outside`) is what tools
 * set; the untrusted-content marker is a second net for a tool that wraps its text and forgot the flag.
 */
export const carriesOutsideContent = (result: { outside?: boolean; extractedContent?: string | null }): boolean =>
  result.outside === true || !!result.extractedContent?.includes(UNTRUSTED_CONTENT_TAG_START);

/** Whether a string answer (a voice tool's) carries content marked as untrusted. */
export const textCarriesOutsideContent = (text: string | undefined | null): boolean =>
  !!text && text.includes(UNTRUSTED_CONTENT_TAG_START);

// Chats someone other than him started: a rule never answers for them
const NOT_HIS: ReadonlySet<string> = new Set(['agent', 'workflow', 'brief', 'desktop', 'brain']);

/**
 * Whether a rule for one recipient (#206, "tell Tunde…") may answer, by the narrower policy `rulesMayAnswer` leaves
 * room for. His own chats only, the panel's or his WhatsApp's, and only while the chat has read nothing from outside
 * (a page, an email, or a photo, document or link preview he sent on WhatsApp: the bridge marks those). Only his own
 * typed or spoken words can get a person messaged without a click.
 */
export async function recipientRuleMayAnswer(context: Pick<AgentContext, 'taskId'> & { tainted?: boolean }) {
  const thread = await threadStore.get(context.taskId).catch(() => undefined);
  if (!thread || (thread.origin && NOT_HIS.has(thread.origin))) return false;
  if (context.tainted || withTaint(thread).tainted === true) return false;
  if (thread.voiceThreadId) {
    const voice = await threadStore.get(thread.voiceThreadId).catch(() => undefined);
    return Boolean(voice) && withTaint(voice!).tainted !== true;
  }
  return true;
}
