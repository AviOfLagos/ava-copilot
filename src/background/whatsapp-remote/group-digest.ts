import type { WhatsAppGroup } from '@src/shared/lib/protocol/companion';

/**
 * The weekly WhatsApp groups digest (#20): plain counts for each group Ava is on in, sent to him on Monday
 * morning. Plain code, no model; nothing anyone said is in it.
 */

export const GROUP_DIGEST_JOB = 'whatsapp_group_digest';
export const GROUP_DIGEST_KEY = 'whatsapp-remote:group-digest';
// Mondays at 09:00 on this computer's clock
export const GROUP_DIGEST_CRON = '0 9 * * 1';

const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

/** The digest's words, or null when no group that is on had anything this week. */
export function groupDigest(groups: WhatsAppGroup[]): string | null {
  const blocks = groups
    .filter(group => group.on && group.days.length)
    .map(group => {
      const sum = (pick: (day: WhatsAppGroup['days'][number]) => number) =>
        group.days.reduce((total, day) => total + pick(day), 0);
      const messages = sum(day => day.messages);
      const hours = Array.from({ length: 24 }, (_, hour) => sum(day => day.hours[hour]));
      const busiest = hours.indexOf(Math.max(...hours));
      const busiestDay = group.days.reduce((best, day) => (day.messages > best.messages ? day : best));
      const asked = sum(day => day.mentions);
      const answered = sum(day => day.answered);
      const lines = [
        `*${group.name}*: ${plural(messages, 'message')}, up to ${plural(Math.max(...group.days.map(day => day.active)), 'person', 'people')} a day`,
        `Joined ${sum(day => day.joins)}, left ${sum(day => day.leaves)}. ${plural(
          sum(day => day.questions),
          'question',
        )} asked.`,
      ];
      if (messages) {
        lines.push(`Busiest: ${busiestDay.day}, around ${String(busiest).padStart(2, '0')}:00.`);
      }
      if (asked) lines.push(`I was asked ${plural(asked, 'time')} and answered ${answered}.`);
      return lines.join('\n');
    });
  if (!blocks.length) return null;
  return `Your WhatsApp groups, last 7 days:\n\n${blocks.join('\n\n')}`;
}
