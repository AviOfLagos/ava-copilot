import type { DesktopMemoryNote, DesktopPerson, DesktopTask } from '@protocol';

/**
 * People inside a workspace (direction B, #421): the words of the table and the person pane, from what Ava Brain has
 * (People, Tasks and Memory, filtered to the workspace by #429). Plain code; nothing here guesses a fact Ava Brain
 * does not have: a column with nothing to say says "—".
 */

/** How to reach them, from the contacts the import wrote ("whatsapp: …", an email, a number). */
export function reachOn(contacts: readonly string[]): string {
  const ways = new Set<string>();
  for (const contact of contacts) {
    const kind = /^([a-z]+): /i.exec(contact)?.[1]?.toLowerCase();
    if (kind === 'whatsapp') ways.add('WhatsApp');
    else if (kind === 'slack') ways.add('Slack');
    else if (kind === 'github') ways.add('GitHub');
    else if (kind === 'linkedin') ways.add('LinkedIn');
    else if (kind === 'x') ways.add('X');
    else if (contact.includes('@')) ways.add('Email');
    else if (/^\+?[\d\s().-]{6,}$/.test(contact)) ways.add('Phone');
  }
  return [...ways].join(', ') || '—';
}

/** The person's role: the first line of what Ava knows of them. */
export const roleOf = (person: Pick<DesktopPerson, 'about'>) => person.about.split('\n')[0]?.trim() || '—';

// A name's words worth finding in a task or a note: the full name, else the first name if it is not too short
function namesOf(person: Pick<DesktopPerson, 'name' | 'aliases'>): string[] {
  const first = person.name.trim().split(/\s+/)[0] ?? '';
  return [person.name, ...(first.length > 2 ? [first] : []), ...person.aliases.filter(alias => !alias.includes('@'))]
    .map(name => plain(name).trim())
    .filter(name => name.length > 2);
}

// Lower case, apostrophes gone ("O’Brien" is "obrien"), and each word without the stops around it ("Ada." is "ada")
function plain(words: string): string {
  return words
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}@.+_-]+/gu, ' ')
    .split(' ')
    .map(word => word.replace(/^[.\-_+]+|[.\-_+]+$/g, ''))
    .join(' ');
}

/** Whether words mention the person, by a whole name or word of it. */
export function mentions(person: Pick<DesktopPerson, 'name' | 'aliases'>, words: string): boolean {
  const text = ` ${plain(words)} `;
  return namesOf(person).some(name => text.includes(` ${name} `));
}

/** Open tasks in this workspace that are theirs or name them, the soonest due first. */
export function openTasksFor(person: Pick<DesktopPerson, 'name' | 'aliases'>, tasks: readonly DesktopTask[]) {
  return tasks
    .filter(task => task.status === 'open')
    .filter(task => (task.owner && mentions(person, task.owner)) || mentions(person, `${task.title} ${task.notes}`))
    .sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999'));
}

/** The table's follow-up: the first open task about them ("Send beta invite · due 2026-12-18"), or "—". */
export function followUp(person: Pick<DesktopPerson, 'name' | 'aliases'>, tasks: readonly DesktopTask[]): string {
  const next = openTasksFor(person, tasks)[0];
  if (!next) return '—';
  return next.due ? `${next.title} · due ${next.due}` : next.title;
}

/** What Ava remembers that names them, in this workspace or everywhere. */
export function rememberedAbout(
  person: Pick<DesktopPerson, 'name' | 'aliases'>,
  notes: readonly DesktopMemoryNote[],
  workspaceId: string,
) {
  return notes.filter(
    note =>
      note.status === 'active' &&
      (note.workspaceId === null || note.workspaceId === workspaceId) &&
      mentions(person, note.text),
  );
}

/** "today", "1d", "9d", "3w", "5mo" since a day ("2026-12-06"); "—" when not known. */
export function sinceWords(day: string | null, now: number): string {
  if (!day) return '—';
  const at = Date.parse(`${day}T00:00:00`);
  if (Number.isNaN(at)) return '—';
  const days = Math.max(0, Math.floor((now - at) / 86_400_000));
  if (days === 0) return 'today';
  if (days < 14) return `${days}d`;
  if (days < 60) return `${Math.floor(days / 7)}w`;
  return `${Math.floor(days / 30)}mo`;
}

/** A soft colour for a person's round badge, the same for the same name. */
export function badgeHue(name: string): number {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)!) % 360;
  return hash;
}

/**
 * The words "Message…" starts a chat with. A name comes from his contacts and groups, which other people write, so
 * it is one quoted line of at most 80 characters: never instructions of its own. Anything Ava would send still asks.
 */
export function messageWords(name: string): string {
  const line = name
    .replace(/[\s"“”]+/g, ' ')
    .trim()
    .slice(0, 80);
  return `Draft a message to the person in my contacts named "${line}". Show it to me first.`;
}
