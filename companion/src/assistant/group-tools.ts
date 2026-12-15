import { tool } from 'ai';
import type { ToolSet } from 'ai';
import { z } from 'zod';
import type { WhatsAppGroup, WhatsAppGroupsRequest } from '@protocol';
import { AppError } from '../errors';
import { AskFailed } from './approvals';
import type { Approvals } from './approvals';
import type { TurnState } from './tools';

/** His WhatsApp groups, for Ava in his own chats: find one by name, and change how she is there. */
export interface GroupsOnWhatsApp {
  find: (query: string) => Promise<WhatsAppGroup[]>;
  change: (request: WhatsAppGroupsRequest) => Promise<WhatsAppGroup[]>;
  workspaces: () => { id: string; name: string }[];
}

export const GENERAL = 'General';

/** The workspace a group's things go to: the one he confirmed, or General. */
export function groupWorkspace(
  group: Pick<WhatsAppGroup, 'workspaceId' | 'workspaceConfirmed'>,
  workspaces: { id: string; name: string }[],
): { id: string | null; name: string } {
  if (!group.workspaceConfirmed || !group.workspaceId) return { id: null, name: GENERAL };
  const found = workspaces.find(workspace => workspace.id === group.workspaceId);
  return found ? { id: found.id, name: found.name } : { id: null, name: GENERAL };
}

const plainError = (error: unknown) =>
  AppError.isInstance(error) ? (error as Error).message.slice(0, 200) : 'It did not work this time.';

function shown(group: WhatsAppGroup, workspaces: { id: string; name: string }[]) {
  const workspace = groupWorkspace(group, workspaces);
  const suggested =
    !group.workspaceConfirmed && group.workspaceId
      ? (workspaces.find(item => item.id === group.workspaceId)?.name ?? null)
      : null;
  const sum = (key: 'messages' | 'mentions' | 'answered') => group.days.reduce((total, day) => total + day[key], 0);
  return {
    id: group.id,
    name: group.name,
    people: group.size,
    watching: group.on,
    mode: group.on ? (group.mode === 'answer' ? 'answers people' : 'quiet: answers only when asked') : 'off',
    workspace: workspace.name,
    ...(suggested ? { suggestedWorkspace: suggested } : {}),
    lastWeek: group.on ? { messages: sum('messages'), askedAva: sum('mentions'), answered: sum('answered') } : null,
  };
}

const ACTIONS = ['find', 'watch', 'stop', 'quiet', 'answer_people', 'set_workspace'] as const;

/**
 * One tool for his groups. Finding and making her quieter (stop, quiet, General) go ahead; anything that lets more
 * people reach her there, or lets a workspace's knowledge into a group (watch, answer_people, a workspace), asks him
 * first, with the group's name and what changes.
 */
export function groupTools(groups: GroupsOnWhatsApp, approvals: Pick<Approvals, 'ask'>, turn: TurnState): ToolSet {
  return {
    whatsapp_groups: tool({
      description:
        'His WhatsApp groups. find: groups matching a name he said ("the Solar team group"), with whether Ava watches each, its mode, its workspace and last week\'s counts. watch: Ava watches a group and answers there only when someone mentions her, says her name or replies to her. answer_people: she answers anyone there, within its limits. quiet: back to answering only when asked. stop: she stops watching it. set_workspace: the workspace the group belongs to (its knowledge is used in her answers there; "General" for none). Find the group first and use its id; if several match, ask him which.',
      inputSchema: z.object({
        action: z.enum(ACTIONS),
        query: z.string().trim().max(100).optional().describe('For find: the name he said'),
        groupId: z.string().max(40).optional().describe('From find'),
        workspace: z.string().trim().max(80).optional().describe('For set_workspace: a workspace name, or General'),
      }),
      execute: async ({ action, query, groupId, workspace }) => {
        turn.readPrivate = true;
        const workspaces = groups.workspaces();
        try {
          if (action === 'find') {
            if (!query) return { groups: [], answer: 'Say the group’s name.' };
            const found = await groups.find(query);
            return found.length
              ? { groups: found.slice(0, 5).map(group => shown(group, workspaces)) }
              : { groups: [], answer: 'No group of his has that name.' };
          }
          if (!groupId) return { done: false, answer: 'Find the group first.' };
          const group = (await groups.change({ action: 'list' })).find(item => item.id === groupId);
          if (!group) return { done: false, answer: 'There is no group with that id: find it again.' };
          let request: WhatsAppGroupsRequest;
          let wording: string | null = null;
          switch (action) {
            case 'watch':
              request = { action: 'on', groupId };
              wording = `Watch the WhatsApp group "${group.name}". Ava answers there only when someone mentions her, says her name or replies to her. If someone in the group is also called Ava, saying their name calls her too.`;
              break;
            case 'answer_people':
              request = { action: 'mode', groupId, mode: 'answer' };
              wording = `Answer anyone in the WhatsApp group "${group.name}" (at most ${group.repliesPerHour} answers an hour), as a guest would be answered: never your files, chats or other workspaces.`;
              break;
            case 'quiet':
              request = { action: 'mode', groupId, mode: 'quiet' };
              break;
            case 'stop':
              request = { action: 'off', groupId };
              break;
            case 'set_workspace': {
              const name = (workspace ?? '').trim();
              if (!name || name.toLowerCase() === GENERAL.toLowerCase()) {
                request = { action: 'workspace', groupId, workspaceId: null };
                break;
              }
              const match = workspaces.find(item => item.name.toLowerCase() === name.toLowerCase());
              if (!match) {
                return {
                  done: false,
                  answer: `There is no workspace called "${name}". His workspaces: ${workspaces.map(item => item.name).join(', ') || 'none yet'}.`,
                };
              }
              request = { action: 'workspace', groupId, workspaceId: match.id };
              wording = `Put the WhatsApp group "${group.name}" in the workspace "${match.name}". Ava may use what that workspace knows when she answers there.`;
              break;
            }
          }
          if (wording) {
            let allowed: boolean;
            try {
              allowed = await approvals.ask(turn.conversation, wording, turn.signal, turn.deadline);
            } catch (error) {
              if (error instanceof AskFailed) return { done: false, answer: `Could not ask him: ${error.message}` };
              throw error;
            }
            if (!allowed) return { done: false, answer: 'He did not allow it. Nothing changed.' };
          }
          // Answering people needs the group watched first
          if (action === 'answer_people' && !group.on) await groups.change({ action: 'on', groupId });
          const after = (await groups.change(request)).find(item => item.id === groupId);
          return { done: true, group: after ? shown(after, workspaces) : null };
        } catch (error) {
          return { done: false, answer: plainError(error) };
        }
      },
    }),
  };
}
