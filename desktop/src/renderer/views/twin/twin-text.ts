import type {
  TwinDraftReply,
  TwinOverview,
  TwinPersonView,
  TwinQuestionView,
  TwinQuizStats,
  TwinSourceView,
  TwinWaitingView,
} from '@protocol';

/** The Twin page's words (docs/twin): plain sentences from what Ava Brain answered, so they can be tested alone. */

const count = (value: number, one: string, many = `${one}s`) =>
  `${value.toLocaleString('en')} ${value === 1 ? one : many}`;

export function ago(then: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - then) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

/** The one line under the title: what it has learned from, or what to do first. */
export function learnedLine(overview: Pick<TwinOverview, 'settings' | 'counts' | 'model'>): string {
  if (!overview.settings.enabled) return 'Off. It learns nothing and writes nothing.';
  if (overview.counts.mine === 0) return 'On, with nothing learned yet. Add an export of your chats below.';
  // Messages read but no style made from them yet: still learned from, never "nothing" (#352)
  const learned = `Learned from ${count(overview.counts.mine, 'message')} of yours to ${count(overview.counts.people, 'person', 'people')}.`;
  return overview.model ? `${learned} Style version ${overview.model.version}.` : learned;
}

const KIND_NAMES: Record<string, string> = {
  whatsapp_export: 'WhatsApp export',
  whatsapp_live: 'WhatsApp Web, read by Ava',
  instagram: 'Instagram export',
  messenger: 'Messenger export',
  telegram: 'Telegram export',
  contacts: 'Contacts',
  ava_people: 'Ava’s People',
};
export const kindName = (kind: string) => KIND_NAMES[kind] ?? kind.replace(/_/g, ' ');

export function sourceLine(source: TwinSourceView, now: number): string {
  if (source.status === 'failed')
    return `${kindName(source.kind)} · Could not read it${source.error ? `: ${source.error}` : '.'}`;
  if (source.status === 'reading') return `${kindName(source.kind)} · Reading…`;
  const parts = [kindName(source.kind)];
  if (source.messages) {
    parts.push(`${count(source.conversations, 'chat')}, ${count(source.mine, 'message')} of yours`);
  }
  if (source.readAt) parts.push(`read ${ago(source.readAt, now)}`);
  return parts.join(' · ');
}

const GROUP_NAMES: Record<string, string> = {
  family: 'Family',
  friend: 'Friends',
  work: 'Work',
  customer: 'Customers',
  other: 'Other',
};
export const groupName = (group: string) => GROUP_NAMES[group] ?? group;

/** Where the twin knows someone: "WhatsApp, Instagram · 214 messages from you". */
export function personLine(person: TwinPersonView): string {
  const places = [...new Set(person.handles.map(handle => handle.platform))];
  const parts = [places.join(', ') || 'No app yet'];
  if (person.mine) parts.push(`${count(person.mine, 'message')} from you`);
  return parts.join(' · ');
}

/** Why there are no drafts for someone, before the rest of their line. */
export function neverLine(person: Pick<TwinPersonView, 'never' | 'covered'>): string {
  if (person.covered) return 'No drafts until you answer the question about them · ';
  return person.never ? 'Ava never writes as you to them · ' : '';
}

/** One side of a "same person?" question: the name and where it is from. */
export function sideLine(person: TwinPersonView): string {
  const handle = person.handles.find(each => each.kind !== 'name') ?? person.handles[0];
  if (!handle) return person.name;
  const shown = handle.kind === 'name' || handle.display === person.name ? '' : ` (${handle.display})`;
  return `${person.name}${shown} on ${handle.platform}`;
}

export function questionLine(question: TwinQuestionView): string {
  return `Is ${sideLine(question.a)} the same person as ${sideLine(question.b)}?`;
}

export function whyLine(question: TwinQuestionView): string {
  return question.why.length ? `Asked because of ${question.why.join(' and ')}.` : '';
}

const percent = (value: number) => `${Math.round(value * 100)}%`;

/** How often he took the twin's reply for his own, honestly: a few rounds say little. */
export function quizLine(stats: TwinQuizStats): string {
  if (!stats.asked) return 'No rounds yet.';
  const base = `It fooled you ${stats.fooled} of ${count(stats.asked, 'time')}`;
  if (stats.rate === null || stats.low === null || stats.high === null) return `${base}.`;
  if (stats.asked < 10) return `${base}. Play ${10 - stats.asked} more for a number worth trusting.`;
  return `${base} (${percent(stats.rate)}; with this many rounds, the truth is between ${percent(stats.low)} and ${percent(stats.high)}). 50% means you cannot tell it from yourself.`;
}

/** Who would write a draft, in his words. */
export function writerLine(writer: TwinOverview['writer'], cloudDrafts: boolean): string {
  if (writer === 'local') {
    return 'Drafts are written by the model in Settings, which is at an address on this Mac, from your own past replies.';
  }
  if (writer === 'cloud' && cloudDrafts) {
    return 'Your cloud model may help write drafts, only for chats from the sources you opened to it under “Teach it”.';
  }
  if (writer === 'cloud') return 'Drafts are picked from your own past replies. Your cloud model sees nothing.';
  return 'Drafts are picked from your own past replies. No model is used.';
}

/** What leaves this Mac for one draft a cloud model helps write: all of it, plainly. */
export const CLOUD_SEES =
  'For each draft it is sent: how you write, the name of the person, the last messages of that chat (theirs and yours), and a few of your past replies (to them, and short phrases you use with everyone). Never your contacts, or what anyone wrote to you in another chat.';

/** The line under the title: where what it learns is kept, and what may leave. */
export function keptLine(writer: TwinOverview['writer'] | null, cloudDrafts: boolean): string {
  if (writer === 'cloud' && cloudDrafts) {
    return 'It never sends a message. What it learns is kept on this Mac; your cloud model is sent what a draft needs, for the sources you allowed.';
  }
  return 'It never sends a message, and what it learns stays on this Mac.';
}

/** Why there is no draft, when there is none. */
export function noDraftLine(reason: TwinDraftReply['reason']): string {
  if (reason === 'never_twin') {
    return 'The twin does not write as you to this person: you said never, of them or of someone with the same name you have not told apart yet.';
  }
  if (reason === 'nothing_learned') return 'Nothing is learned yet. Add an export of your chats first.';
  return 'You have not answered anything like this before. Type what you would say, and it learns it.';
}

export function sensitiveLine(sensitive: TwinDraftReply['sensitive']): string | null {
  if (!sensitive) return null;
  const about = sensitive === 'money' ? 'money' : sensitive === 'legal' ? 'a legal matter' : 'health';
  return `This is about ${about}. Ava only ever drafts these: read it before anything goes.`;
}

export const scopeName = (scope: string, people: readonly TwinPersonView[] = []): string => {
  if (scope === 'all') return 'Everyone';
  if (scope.startsWith('group:')) return groupName(scope.slice(6));
  const person = people.find(each => `person:${each.id}` === scope);
  return person ? person.name : 'One person';
};

/** A card that leans on a wider one says so: few messages to one person say little alone. */
export function basisLine(card: { messages: number; basis: string }, scope: string): string {
  const own = `From ${count(card.messages, 'message')} of yours here.`;
  if (card.basis === scope) return own;
  const wider =
    card.basis === 'all'
      ? 'how you write to everyone'
      : `how you write to ${groupName(card.basis.slice(6)).toLowerCase()}`;
  return `${own} That is few, so it leans on ${wider}.`;
}

/** What adding exports did, in one line. */
export function addedLine(sum: {
  chats: number;
  mine: number;
  failed: string[];
  questions: number;
  read: number;
}): string {
  const parts: string[] = [];
  if (sum.chats || sum.mine) {
    parts.push(`Read ${count(sum.chats, 'chat')} with ${count(sum.mine, 'message')} of yours.`);
  } else if (!sum.failed.length) {
    parts.push('Read it. Nothing new in it.');
  }
  if (sum.failed.length) {
    parts.push(`Could not read ${count(sum.failed.length, 'file')}: ${sum.failed[0]}`);
  }
  if (sum.questions) {
    parts.push(`${count(sum.questions, 'question')} for you under People.`);
  }
  return parts.join(' ');
}

/** Where a draft came from: his own past reply, or a model writing in his style. */
export function candidateLine(candidate: { predictor: string }, generator: TwinDraftReply['generator']): string {
  if (candidate.predictor === 'retrieval') return 'What you said before, in a moment like this';
  if (generator === 'cloud') return 'Written in your style by your cloud model';
  if (generator === 'local') return 'Written in your style by your model on this Mac';
  return 'Written in your style';
}

/** One style version: what it was learned from and how its drafts fared. */
export function versionLine(
  version: { messages: number; note: string },
  stats?: { drafts: number; used: number; edited: number; rejected: number; notMe: number; seen?: number },
): string {
  const parts = [`${count(version.messages, 'message')}`];
  if (version.note) parts.push(version.note);
  if (stats?.drafts) {
    const kept = stats.used + stats.edited;
    parts.push(`${kept} of ${count(stats.drafts, 'draft')} used`);
    // Answers nobody pressed: the twin read what became of the draft off what he sent
    if (stats.seen) parts.push(`${stats.seen} read from what you sent`);
  }
  return parts.join(' · ');
}

/**
 * What the twin holds, as one mark: it changes when an export is read or removed, people are joined or forgotten,
 * or the style is built again, by him here or by the Downloads watch.
 */
export function heldMark(overview: Pick<TwinOverview, 'counts' | 'model' | 'sources'>): string {
  const { messages, mine, people, questions } = overview.counts;
  return [messages, mine, people, questions, overview.model?.version ?? 0, overview.sources.length].join(':');
}

// After "Copy" on a draft: nothing went anywhere, and nothing was learned yet
/**
 * What he is told after copying a draft. Only a draft that answers a message of theirs is learned from what he then
 * sends (the twin finds his reply next to their message); a nudge he starts himself has nothing to be found next to.
 */
export const copiedLine = (answers: boolean) =>
  answers
    ? 'Copied. Nothing was sent. When Ava next reads that chat, the twin learns from what you really sent.'
    : 'Copied. Nothing was sent.';

const DAY_MS = 24 * 60 * 60_000;

/** The heading over the list of people waiting. */
export const waitingTitle = (count_: number) =>
  count_ === 1 ? '1 person is waiting on you' : `${count_.toLocaleString('en')} people are waiting on you`;

const APP_NAMES: Record<string, string> = {
  whatsapp: 'WhatsApp',
  instagram: 'Instagram',
  telegram: 'Telegram',
  messenger: 'Messenger',
  imessage: 'iMessage',
};
/** An app as he knows it. */
export const appName = (platform: string) =>
  APP_NAMES[platform] ?? platform.slice(0, 1).toUpperCase() + platform.slice(1).replace(/_/g, ' ');

/** What kind of step a waiting line is, in a word or two. */
export function waitingKind(item: Pick<TwinWaitingView, 'kind' | 'to'>): string {
  if (item.kind === 'reply') return 'Waiting for your reply';
  if (item.kind === 'move_app') return item.to ? `Try ${appName(item.to)}` : 'Try another app';
  return 'Follow up';
}

/**
 * How far to trust a waiting line: the twin knows a chat only as of its last read. An export shows the chat as it
 * was when it was made, so he may have answered since.
 */
export function freshLine(item: Pick<TwinWaitingView, 'readAt'>, now: number): string | null {
  if (item.readAt === null) return 'Ava cannot say when it last read this chat: you may have answered since.';
  if (now - item.readAt < DAY_MS / 2) return null;
  return `Ava last read this chat ${ago(item.readAt, now)}: you may have answered since.`;
}

/** What to ask the twin for on a waiting line that has nothing of theirs to answer. */
export const NUDGE_ASK = 'A short, friendly follow-up on my last message to them.';
