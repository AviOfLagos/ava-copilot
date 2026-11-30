import type { DesktopSkillsReply, MirrorSkill, QueuedSkillsChange } from '@protocol';
import { skillToMarkdown } from '../../../../../src/storage/lib/skills/parse';

/**
 * The Skills view's words (docs/desktop-port.md §3, wave 2), as the browser's Skills: his own first, then the built-in
 * ones. Plain functions, tested on their own.
 */

export const SOURCE_WORDS: Record<MirrorSkill['source'], string> = {
  builtin: 'built-in',
  imported: 'installed',
  taught: 'taught',
  written: 'yours',
};

/** His own first (newest first), then the built-in ones by name. */
export function ordered(skills: MirrorSkill[]): { yours: MirrorSkill[]; builtin: MirrorSkill[] } {
  return {
    yours: skills.filter(skill => skill.source !== 'builtin').sort((a, b) => b.updatedAt - a.updatedAt),
    builtin: skills.filter(skill => skill.source === 'builtin').sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** Where it loads, in a line. */
export function appliesTo(skill: MirrorSkill): string {
  if (skill.urls.length) return skill.urls.join(', ');
  if (skill.keywords.length) return `Any page, when the task says: ${skill.keywords.join(', ')}`;
  return 'When you call it';
}

export function skillLine(skill: MirrorSkill): string {
  return [`/${skill.id}`, SOURCE_WORDS[skill.source], skill.description].filter(Boolean).join(' · ');
}

/** Only a skill he wrote (or taught) is edited here; an installed one's review, and the built-ins, stay as they are. */
// A skill shown cut short is edited in the browser, so an edit here never cuts the real one
export const canEdit = (skill: MirrorSkill) => skill.source !== 'builtin' && !skill.external && !skill.truncated;

/** The Markdown file an edit starts from, as the browser's Skills settings show it. */
export const markdownOf = (skill: MirrorSkill) => skillToMarkdown(skill);

/** Whether it reads as on, with a change he made here that the browser has not made yet. */
export function shownEnabled(skill: MirrorSkill, pending: QueuedSkillsChange[]): boolean {
  const change = pending.find(item => item.change.id === skill.id && item.change.kind === 'enabled')?.change;
  return change && change.kind === 'enabled' ? change.enabled : skill.enabled;
}

export const waitingFor = (pending: QueuedSkillsChange[], id: string) => pending.some(item => item.change.id === id);

export const CONFIRM_EDIT =
  'What you save becomes guidance Ava follows in the browser whenever this skill loads. Save it?';

/** The newest failure the browser told of, if it is recent. */
export function recentFailure(reply: Pick<DesktopSkillsReply, 'failed'>, now: number): string | null {
  const last = reply.failed[0];
  return last && now - last.at < 10 * 60_000 ? last.message : null;
}
