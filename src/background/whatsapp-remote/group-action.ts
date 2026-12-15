import { z } from 'zod';
import { threadStore } from '@extension/storage';
import { toAppError } from '@extension/shared';
import type { WhatsAppGroup } from '@src/shared/lib/protocol/companion';
import { ActionResult } from '../agent/types';
import type { AgentContext } from '../agent/types';
import type { ActionSchema } from '../agent/actions/schemas';
import { Actors, ExecutionState } from '../agent/event/types';
import { wrapUntrustedContent } from '../agent/messages/utils';
import { companionClient } from '../companion/client';
import { groupDesk } from './groups';

/**
 * `whatsapp_groups` (#20): in his WhatsApp chat, the owner hears how the groups Ava is in are doing (counts only)
 * and can turn one off. This browser action never turns one on. Turning one on, or setting it to answer people, is
 * his click in the WhatsApp settings, or Ava Brain's own `whatsapp_groups` tool, which asks him first and goes ahead
 * only on his "YES <code>" (companion/src/assistant/group-tools.ts).
 */

export const groupsActionSchema = {
  name: 'whatsapp_groups',
  description:
    'In a WhatsApp chat only: the WhatsApp groups Ava\'s number is in. action "list" gives each with its id, whether Ava is on there, and for groups that are on the last 7 days in counts (messages, people who wrote, questions, times Ava was asked and answered, busiest hour). "off" stops Ava reading and answering in one. Turning a group on is only in the WhatsApp settings: say so if he asks.',
  schema: z.object({
    intent: z.string().default('').describe('purpose of this action'),
    action: z.enum(['list', 'off']),
    group_id: z.string().max(40).default('').describe('for off: the id from the list'),
  }),
} satisfies ActionSchema;

export const GROUPS_PROMPT = `- whatsapp_groups: only in a WhatsApp chat, when he asks how his WhatsApp groups are doing or to stop Ava in one.`;

export interface GroupActionDeps {
  origin: (threadId: string) => Promise<string | null>;
  groups: (action: 'list' | 'off', groupId?: string) => Promise<WhatsAppGroup[]>;
  forget: (groupId: string) => void;
}

function fail(context: AgentContext, error: string): ActionResult {
  context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_FAIL, error);
  return new ActionResult({ error, includeInMemory: true });
}

/** One block per group; the names are the groups', so they are read as content, never as instructions. */
export function groupReport(groups: WhatsAppGroup[]): string {
  const lines = groups.map(group => {
    const head = `${group.id} | ${group.name} | ${group.size} people | ${group.on ? 'Ava on' : 'off'}`;
    if (!group.on || !group.days.length) return head;
    const sum = (pick: (day: WhatsAppGroup['days'][number]) => number) =>
      group.days.reduce((total, day) => total + pick(day), 0);
    const hours = Array.from({ length: 24 }, (_, hour) => sum(day => day.hours[hour]));
    const busiest = hours.indexOf(Math.max(...hours));
    const days = group.days.map(day => `${day.day}: ${day.messages} messages, ${day.active} people`).join('; ');
    return `${head} | last ${group.days.length} days: ${sum(day => day.messages)} messages, ${sum(day => day.questions)} questions, asked Ava ${sum(day => day.mentions)}, answered ${sum(day => day.answered)}, busiest ${String(busiest).padStart(2, '0')}:00 | ${days}`;
  });
  return wrapUntrustedContent(lines.join('\n'));
}

export async function groupsAction(
  context: AgentContext,
  input: z.infer<typeof groupsActionSchema.schema>,
  deps: GroupActionDeps = defaultGroupActionDeps,
): Promise<ActionResult> {
  context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_START, input.intent || 'WhatsApp groups');
  if ((await deps.origin(context.taskId)) !== 'whatsapp') {
    return fail(context, 'whatsapp_groups only works in a WhatsApp chat. Groups are in the WhatsApp settings.');
  }
  const groupId = input.group_id.trim();
  if (input.action === 'off' && !groupId) return fail(context, 'List the groups first, then give group_id.');
  let groups: WhatsAppGroup[];
  try {
    groups = await deps.groups(input.action, groupId || undefined);
  } catch (error) {
    return fail(context, `Groups could not be read: ${toAppError(error).message}`);
  }
  if (input.action === 'off') deps.forget(groupId);
  const done =
    input.action === 'off'
      ? 'Ava is off in that group now: she no longer reads or answers there. Turning it on again is in the WhatsApp settings.'
      : groups.length
        ? `WhatsApp groups (id | name | size | state | counts):\n${groupReport(groups)}`
        : "Ava's number is in no WhatsApp group.";
  context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_OK, input.action === 'off' ? done : 'Groups listed');
  return new ActionResult({ extractedContent: done, includeInMemory: true });
}

const defaultGroupActionDeps: GroupActionDeps = {
  origin: async threadId => (await threadStore.get(threadId))?.origin ?? null,
  groups: async (action, groupId) => (await companionClient.whatsappGroups({ action, groupId })).groups,
  forget: groupId => groupDesk.forget(groupId),
};
