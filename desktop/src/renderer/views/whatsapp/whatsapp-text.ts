import { WHATSAPP_NUMBER } from '@protocol';
import type { WhatsAppGroup, WhatsAppGuest, WhatsAppJoinCode } from '@protocol';

/** The extension's words for Settings › Connections › WhatsApp, so he finds the same things in both. */
export const WA_WORDS = {
  phoneTitle: 'Your phone',
  phoneHint: 'Text Ava a short code from the phone you’ll use, so she knows where to answer you. No scan needed.',
  phoneConnect: 'Get a code to text Ava',
  phoneSend: 'In WhatsApp on your phone, send this code as a message to Ava’s number:',
  phoneWaiting: 'Waiting for your message… The code works for 15 minutes.',
  phoneConnected: 'Connected. Ava answers you in that chat.',
  ownerLabel: 'Your other number (only if Ava has a number of her own)',
  ownerHint:
    'Digits with the country code, no +. Save it as a contact on Ava’s phone. Leave empty to use only the “Message yourself” chat.',
  ownerSave: 'Save number',
  test: 'Send a test message',
  testSent: 'Sent. Look in WhatsApp.',
  foldersTitle: 'Files Ava may send you',
  foldersHint:
    'Ava sends files only from these folders, and asks you on WhatsApp before the first one from each. Hidden folders and the Mac’s own are refused.',
  foldersNone: 'No folders yet: Ava cannot send files from this Mac.',
  foldersAdd: 'Add folder',
  guestsTitle: 'Other people who may talk to Ava',
  guestsHint:
    'Anyone who sends one of these codes to Ava’s number becomes a guest. Guests only chat: no tasks on this computer, nothing of yours. Everyone else gets no reply.',
  guestsNoCodes: 'No join codes.',
  guestsNone: 'No guests yet.',
  guestsMake: 'Make a code',
  groupsTitle: 'WhatsApp groups',
  groupsHint:
    'Groups Ava’s number is in. In a group you turn on, Ava stays quiet unless someone @mentions her, says her name or replies to her; set it to answer people and she answers anyone there, as guests. She takes no instruction from anyone there, and uses only the knowledge of the group’s workspace (none in General).',
  groupsHintOwn:
    'Groups you are in. Ava is linked to your own account, so in a group she writes as you: she answers only when someone says her name (“Ava, …”) or replies to her, starts her answers with “Ava:”, and takes no instruction from anyone there. She uses only the knowledge of the group’s workspace (none in General).',
  groupsNone: 'Ava’s number is in no group.',
  groupsManage: 'Joining, leaving, renaming and members: in the browser, Settings › Connections › WhatsApp.',
  groupsMode: 'Answers',
  groupsQuiet: 'Only when asked',
  groupsAnswer: 'Anyone here',
  groupsWorkspace: 'Workspace',
  groupsGeneral: 'General',
} as const;

/** What his second click agrees to, per change that lets someone new reach Ava or lets Ava send more. */
export const CONFIRM_WORDS = {
  owner: 'Ava will take instructions from this number on WhatsApp.',
  folder: 'Ava may send you files from this folder (she asks on WhatsApp before the first one).',
  code: 'Anyone who sends this code to Ava’s number may chat with her.',
  resume: 'This guest may chat with Ava again.',
  group:
    'Ava will answer in this group when someone mentions her, says her name or replies to her. If someone in the group is also called Ava, saying their name calls her too.',
  answer: 'Ava will answer anyone in this group, as guests, within its limits.',
  workspace: 'Ava may use what this workspace knows when she answers in this group.',
} as const;

/** The workspace a group is in, as he sees it: the one he confirmed, or General (with a suggestion, if any). */
export function groupWorkspaceLine(group: WhatsAppGroup, workspaces: { id: string; name: string }[]): string {
  const name = (id: string | null) => workspaces.find(workspace => workspace.id === id)?.name ?? null;
  if (group.workspaceConfirmed && name(group.workspaceId)) return name(group.workspaceId)!;
  const suggested = group.workspaceId ? name(group.workspaceId) : null;
  return suggested ? `General (suggested: ${suggested})` : 'General';
}

/** His other number as typed: digits only (spaces, dashes and a leading + dropped), or a reason it is not one. */
export function ownerNumber(typed: string): { number: string | null } | { problem: string } {
  const digits = typed.replace(/[\s\-().]/g, '').replace(/^\+/, '');
  if (!digits) return { number: null };
  if (!WHATSAPP_NUMBER.test(digits)) return { problem: 'Type the number with its country code, digits only.' };
  return { number: digits };
}

const date = (at: number) => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

export function codeLine(code: WhatsAppJoinCode): string {
  const parts = [code.until === null ? 'Until revoked' : `Until ${date(code.until)}`];
  if (code.singleUse) parts.push('One use');
  if (code.uses) parts.push(`used ${code.uses}×`);
  return parts.join(' · ');
}

export function guestLine(guest: WhatsAppGuest): string {
  return guest.paused ? `Paused · joined ${date(guest.joinedAt)}` : `Joined ${date(guest.joinedAt)}`;
}

export function groupLine(group: WhatsAppGroup, workspace = ''): string {
  const where = workspace ? ` · ${workspace}` : '';
  if (!group.on) return `${group.size} people · off${where}`;
  const mode = group.mode === 'answer' ? `answers anyone (${group.repliesPerHour} an hour)` : 'quiet';
  const quiet = group.quietStart && group.quietEnd ? ` · silent ${group.quietStart}–${group.quietEnd}` : '';
  if (!group.days.length) return `On · ${mode}${quiet}${where} · nothing yet`;
  const sum = (key: 'messages' | 'mentions' | 'answered') => group.days.reduce((total, day) => total + day[key], 0);
  const people = Math.max(...group.days.map(day => day.active));
  return `On · ${mode}${quiet}${where} · 7 days: ${sum('messages')} messages, up to ${people} people a day, asked Ava ${sum('mentions')}, answered ${sum('answered')}`;
}

/** How long a new code works, as the request's hours (0: until revoked). */
export const CODE_LASTS = [
  { label: '1 day', hours: 24 },
  { label: '1 week', hours: 24 * 7 },
  { label: 'Until revoked', hours: 0 },
] as const;
