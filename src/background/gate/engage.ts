import type { CommitContent } from './probes';
import type { GateTarget } from './classify';
import type { CommitKind, EngageGrant } from '@extension/storage';

/**
 * The audience builder's runs do one thing each (docs/audience-builder.md): read, or follow one person, like one
 * post, or reply to one post with the exact words he approved. Its chat carries that grant (`ThreadRecord.engage`,
 * written only by the agent service from a spec only the audience builder sets). This file decides, in plain code,
 * what a click, a key or a commit in such a chat may do. It never widens anything for a chat without a grant.
 *
 * - Keys are refused outright: a shortcut ("l" likes on X), or Enter on a focused button, would get round the rest.
 * - A follow, like, repost, bookmark, message, connect, block, mute or report click is an engagement. In a read run
 *   every one is refused; a follow run may follow its one person once, on that person's own page, and a like run may
 *   like its one post once, on that post's own page.
 * - A commit (send, post, submit…) is refused in every run but a reply run, where only a send from a "Reply" control
 *   on that post's own page goes ahead without a card, once, when the box holds exactly the approved words and
 *   nothing else. Messages, the composer and anything else are refused.
 * - After one refusal the step is over: every later action is refused too, so a page cannot talk it round.
 */

export type Engagement = 'follow' | 'like' | 'reply' | 'other';

const OTHER =
  /\b(unfollow|repost|retweet|quote|bookmark|share|message|dm|connect|subscribe|block|mute|report|unlike|undo repost|pin|delete|post)\b/i;

/** What a control engages, from what the user would see or hear for it. Null for anything else. */
export function engagementOf(target: Pick<GateTarget, 'label' | 'hints'>): Engagement | null {
  const label = `${target.label} ${target.hints}`.replace(/\s+/g, ' ').trim();
  if (!label) return null;
  // "Following" (the state) and "Followers" (a list) are not a follow click; "Unfollow" is, but not a granted one
  if (/\bunfollow\b/i.test(label)) return 'other';
  if (/^follow\b/i.test(label) || /\bfollow @?[A-Za-z0-9_]+$/i.test(label) || /^follow$/i.test(label)) return 'follow';
  if (/\bunlike\b/i.test(label)) return 'other';
  if (/^like\b/i.test(label) || /\b\d* ?likes?\. like\b/i.test(label)) return 'like';
  // "Reply", or X's icon "12 Replies. Reply"; "Replies" alone is a tab
  if (/^reply\b/i.test(label) || /\breply$/i.test(label)) return 'reply';
  if (OTHER.test(label)) return 'other';
  return null;
}

const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();

function urlOf(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** Whether the page's address is on the granted host (or one of its subdomains). */
export function onHost(grant: Pick<EngageGrant, 'host'>, pageUrl: string): boolean {
  const host = urlOf(pageUrl)?.hostname.toLowerCase();
  return !!host && (host === grant.host || host.endsWith(`.${grant.host}`));
}

const pathOf = (url: string) => (urlOf(url)?.pathname ?? '').replace(/\/+$/, '').toLowerCase();

/** Whether the page is the granted person's own page, or the granted post's own page. */
export function onGrantedPage(grant: EngageGrant, pageUrl: string): boolean {
  if (!onHost(grant, pageUrl)) return false;
  const path = pathOf(pageUrl);
  if (grant.allow === 'follow') return path === `/${grant.handle.toLowerCase()}`;
  if (grant.allow === 'like' || grant.allow === 'reply') return path === pathOf(grant.url) && path.includes('/status/');
  return true;
}

/** A follow control that names someone names the granted person. */
function namesOnly(target: Pick<GateTarget, 'label' | 'hints'>, handle: string): boolean {
  const named = `${target.label} ${target.hints}`.match(/@([A-Za-z0-9_]+)/g) ?? [];
  return named.every(name => name.slice(1).toLowerCase() === handle.toLowerCase());
}

/** Whether what is about to be sent is exactly the approved words, and nothing else was filled in. */
export function holdsExactly(content: CommitContent, text: string): boolean {
  const filled = content.fields.filter(field => normalize(field.value));
  return filled.length === 1 && normalize(filled[0]!.value) === normalize(text);
}

export type EngageVerdict =
  // Not an audience run, or nothing this file decides: the gate goes on as usual
  | { kind: 'pass' }
  // Goes ahead now, without a card, and the grant is used up
  | { kind: 'allow-once' }
  // Opens the reply box on the approved post (a Reply click with nothing typed yet): goes ahead, nothing is used
  | { kind: 'open' }
  // Refused; `why` is what the agent is told. The step is over (the grant is marked refused)
  | { kind: 'refuse'; why: string };

const refuse = (why: string): EngageVerdict => ({ kind: 'refuse', why: `${why} This step is over: answer NOT DONE.` });

/**
 * The verdict for one action in a chat with a grant. `action` is the browser action; `commitKind` is what the gate
 * classified (null: no commit); `content` is read only for a commit.
 */
export function engageVerdict(input: {
  grant: EngageGrant | null | undefined;
  pageUrl: string;
  target: Pick<GateTarget, 'label' | 'hints'>;
  action: 'click' | 'keys' | 'type' | 'other';
  commitKind: CommitKind | null;
  content: CommitContent | null;
}): EngageVerdict {
  const { grant } = input;
  if (!grant) return { kind: 'pass' };
  if (grant.refused) return refuse('An earlier action was refused.');
  if (input.action === 'keys') return refuse('Keys may not be pressed in this step; click and type only.');
  const engagement = input.action === 'click' ? engagementOf(input.target) : null;
  if (engagement === null && input.commitKind === null) return { kind: 'pass' };
  if (!onHost(grant, input.pageUrl)) return refuse(`This step may only act on ${grant.host}.`);

  if (input.commitKind !== null) {
    if (grant.allow !== 'reply') return refuse('This step may not send or post anything.');
    if (grant.used) return refuse('The approved reply was already sent.');
    if (input.commitKind !== 'send' || input.action !== 'click' || engagement !== 'reply') {
      return refuse('Only the Reply button under the approved post may send.');
    }
    if (!onGrantedPage(grant, input.pageUrl)) return refuse("Reply only on the approved post's own page.");
    // Nothing typed anywhere near it: this Reply only opens the box (an empty reply cannot be sent)
    if (!input.content?.fields.some(field => normalize(field.value))) return { kind: 'open' };
    if (!holdsExactly(input.content, grant.text)) return refuse('Only the approved reply, word for word, may be sent.');
    return { kind: 'allow-once' };
  }

  // A click that engages, with no commit
  if (grant.allow === 'reply' && engagement === 'reply') return { kind: 'pass' };
  if ((grant.allow === 'follow' || grant.allow === 'like') && engagement === grant.allow) {
    if (grant.used) return refuse(`The approved ${grant.allow} was already done.`);
    if (!onGrantedPage(grant, input.pageUrl)) {
      return refuse(
        grant.allow === 'follow' ? "Follow only on the person's own page." : "Like only on the post's own page.",
      );
    }
    if (grant.allow === 'follow' && !namesOnly(input.target, grant.handle)) {
      return refuse('Follow only the approved person.');
    }
    return { kind: 'allow-once' };
  }
  return refuse(grant.allow === 'read' ? 'This step may only read the page.' : `This step may only ${grant.allow}.`);
}
