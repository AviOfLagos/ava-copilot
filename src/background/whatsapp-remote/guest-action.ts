import { z } from 'zod';
import { threadStore } from '@extension/storage';
import { toAppError } from '@extension/shared';
import type { WhatsAppGuest } from '@src/shared/lib/protocol/companion';
import { ActionResult } from '../agent/types';
import type { AgentContext } from '../agent/types';
import type { ActionSchema } from '../agent/actions/schemas';
import { Actors, ExecutionState } from '../agent/event/types';
import { wrapUntrustedContent } from '../agent/messages/utils';
import { companionClient } from '../companion/client';
import { guestDesk } from './guests';

/**
 * `whatsapp_guests` (#205): in his WhatsApp chat, the owner lists the people he let in with a join code, and pauses
 * or removes one. It only ever narrows who reaches Ava: a new code, or a paused guest let back in, is his click in
 * the WhatsApp settings, never a model's call.
 */

export const guestsActionSchema = {
  name: 'whatsapp_guests',
  description:
    'In a WhatsApp chat only: the people the owner let talk to Ava with a join code. action "list" names them with their ids; "pause" stops answering one, "remove" takes one off the list (they can rejoin only with a live code). New codes and letting a paused guest back in are only in the WhatsApp settings: say so if he asks.',
  schema: z.object({
    intent: z.string().default('').describe('purpose of this action'),
    action: z.enum(['list', 'pause', 'remove']),
    guest_id: z.string().max(40).default('').describe('for pause and remove: the id from the list'),
  }),
} satisfies ActionSchema;

export const GUESTS_PROMPT = `- whatsapp_guests: only in a WhatsApp chat, when he asks who can talk to Ava or to pause or remove one of them.`;

export interface GuestActionDeps {
  origin: (threadId: string) => Promise<string | null>;
  guests: (action: 'list' | 'pause' | 'remove', guestId?: string) => Promise<WhatsAppGuest[]>;
  forget: (guestId: string) => void;
}

function fail(context: AgentContext, error: string): ActionResult {
  context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_FAIL, error);
  return new ActionResult({ error, includeInMemory: true });
}

/** One line per guest; the names are theirs, so they are read as content, never as instructions. */
export function guestList(guests: WhatsAppGuest[]): string {
  const lines = guests.map(
    guest =>
      `${guest.id} | ${guest.name} | ${guest.paused ? 'paused' : 'active'} | joined ${new Date(guest.joinedAt).toISOString().slice(0, 10)}`,
  );
  return wrapUntrustedContent(lines.join('\n'));
}

export async function guestsAction(
  context: AgentContext,
  input: z.infer<typeof guestsActionSchema.schema>,
  deps: GuestActionDeps = defaultGuestActionDeps,
): Promise<ActionResult> {
  context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_START, input.intent || 'WhatsApp guests');
  if ((await deps.origin(context.taskId)) !== 'whatsapp') {
    return fail(context, 'whatsapp_guests only works in a WhatsApp chat. Guests are in the WhatsApp settings.');
  }
  const guestId = input.guest_id.trim();
  if (input.action !== 'list' && !guestId) return fail(context, 'List the guests first, then give guest_id.');
  let guests: WhatsAppGuest[];
  try {
    guests = await deps.guests(input.action, guestId || undefined);
  } catch (error) {
    return fail(context, `Guests could not be changed: ${toAppError(error).message}`);
  }
  if (input.action !== 'list') deps.forget(guestId);
  const done =
    input.action === 'list'
      ? guests.length
        ? `Guests (id | name | state | joined):\n${guestList(guests)}`
        : 'No one else can talk to Ava. He can make a join code in the WhatsApp settings.'
      : input.action === 'pause'
        ? 'Paused: Ava no longer answers them. Letting them back in is in the WhatsApp settings.'
        : 'Removed. They can come back only with a live join code.';
  context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_OK, input.action === 'list' ? 'Guests listed' : done);
  return new ActionResult({ extractedContent: done, includeInMemory: true });
}

const defaultGuestActionDeps: GuestActionDeps = {
  origin: async threadId => (await threadStore.get(threadId))?.origin ?? null,
  guests: async (action, guestId) => (await companionClient.whatsappGuests({ action, guestId })).guests,
  forget: guestId => guestDesk.forget(guestId),
};
