import { describe, expect, it } from 'vitest';
import type { EngageGrant } from '@extension/storage';
import { engagementOf, engageVerdict, holdsExactly } from '../engage';

const target = (label: string) => ({ label, hints: '' });
const content = (...values: string[]) => ({ fields: values.map(value => ({ label: 'Reply', value })), context: '' });
const POST = 'https://x.com/jane/status/1';

describe('engagementOf', () => {
  it('tells a follow, a like and a reply click from their states and lists', () => {
    expect(engagementOf(target('Follow'))).toBe('follow');
    expect(engagementOf(target('Follow @jane'))).toBe('follow');
    expect(engagementOf(target('Following'))).toBeNull();
    expect(engagementOf(target('Followers'))).toBeNull();
    expect(engagementOf(target('Unfollow @jane'))).toBe('other');
    expect(engagementOf(target('Like'))).toBe('like');
    expect(engagementOf(target('12 Likes. Like'))).toBe('like');
    expect(engagementOf(target('Unlike'))).toBe('other');
    expect(engagementOf(target('Repost'))).toBe('other');
    expect(engagementOf(target('Message'))).toBe('other');
    expect(engagementOf(target('Posts'))).toBeNull();
    expect(engagementOf(target('Reply'))).toBe('reply');
    expect(engagementOf(target('12 Replies. Reply'))).toBe('reply');
    expect(engagementOf(target('Replies'))).toBeNull();
  });
});

describe('engageVerdict', () => {
  const read: EngageGrant = { allow: 'read', host: 'x.com' };
  const follow: EngageGrant = { allow: 'follow', host: 'x.com', handle: 'jane' };
  const like: EngageGrant = { allow: 'like', host: 'x.com', url: POST };
  const reply: EngageGrant = { allow: 'reply', host: 'x.com', url: POST, text: 'Exactly the words he approved here' };
  const verdict = (
    grant: EngageGrant | null,
    label: string,
    commit: 'send' | 'publish' | null = null,
    fields: string[] = [],
    url = POST,
    action: 'click' | 'keys' | 'type' = 'click',
  ) =>
    engageVerdict({
      grant,
      pageUrl: url,
      target: target(label),
      action,
      commitKind: commit,
      content: commit ? content(...fields) : null,
    }).kind;
  const WORDS = 'Exactly the words he approved here';

  it('leaves a chat with no grant to the gate as usual', () => {
    expect(verdict(null, 'Follow')).toBe('pass');
    expect(verdict(null, 'Post', 'publish', ['anything'])).toBe('pass');
    expect(verdict(null, 'l', null, [], POST, 'keys')).toBe('pass');
  });

  it('a read run may not engage or commit, whatever a page says', () => {
    expect(verdict(read, 'Follow')).toBe('refuse');
    expect(verdict(read, 'Like')).toBe('refuse');
    expect(verdict(read, 'Repost')).toBe('refuse');
    expect(verdict(read, 'Reply', 'send', ['hi'])).toBe('refuse');
    expect(verdict(read, 'Posts')).toBe('pass');
  });

  it('refuses every key in a run with a grant (a shortcut likes on X; Enter presses a focused button)', () => {
    expect(verdict(read, 'l', null, [], POST, 'keys')).toBe('refuse');
    expect(verdict(follow, 'Enter Follow', null, [], 'https://x.com/jane', 'keys')).toBe('refuse');
    expect(verdict(reply, 'Control+Enter', null, [], POST, 'keys')).toBe('refuse');
  });

  it('a follow run may follow its one person once, on their own page, and nothing else', () => {
    expect(verdict(follow, 'Follow', null, [], 'https://x.com/Jane')).toBe('allow-once');
    expect(verdict(follow, 'Follow @jane', null, [], 'https://x.com/jane/')).toBe('allow-once');
    expect(verdict({ ...follow, used: true }, 'Follow', null, [], 'https://x.com/jane')).toBe('refuse');
    // Someone else's page, the sidebar's suggestions, another name on the button
    expect(verdict(follow, 'Follow', null, [], 'https://x.com/home')).toBe('refuse');
    expect(verdict(follow, 'Follow', null, [], 'https://x.com/bob')).toBe('refuse');
    expect(verdict(follow, 'Follow @bob', null, [], 'https://x.com/jane')).toBe('refuse');
    expect(verdict(follow, 'Like', null, [], 'https://x.com/jane')).toBe('refuse');
    expect(verdict(follow, 'Follow', null, [], 'https://evil.io/jane')).toBe('refuse');
    expect(verdict(follow, 'Post', 'publish', ['hello'], 'https://x.com/jane')).toBe('refuse');
  });

  it('a like run may like its one post once, on that post’s page', () => {
    expect(verdict(like, 'Like')).toBe('allow-once');
    expect(verdict(like, 'Like', null, [], 'https://x.com/jane/status/2')).toBe('refuse');
    expect(verdict(like, 'Like', null, [], 'https://x.com/home')).toBe('refuse');
  });

  it('a reply run may send only the approved words, once, from Reply on the post’s own page', () => {
    expect(verdict(reply, 'Reply', 'send', ['Exactly the words  he approved here'])).toBe('allow-once');
    expect(verdict(reply, 'Reply', 'send', [`${WORDS}, plus a link`])).toBe('refuse');
    expect(verdict(reply, 'Reply', 'send', [WORDS, 'cc@evil.io'])).toBe('refuse');
    // Nothing typed yet: the click only opens the box, and nothing is used up
    expect(verdict(reply, 'Reply', 'send', [])).toBe('open');
    expect(verdict(reply, '12 Replies. Reply', 'send', [])).toBe('open');
    expect(verdict(reply, 'Reply', 'send', [], 'https://x.com/messages/123-456')).toBe('refuse');
    expect(verdict({ ...reply, used: true }, 'Reply', 'send', [WORDS])).toBe('refuse');
    expect(verdict(reply, 'Follow')).toBe('refuse');
    // A message, the composer, a quote, another post: refused even with the approved words
    expect(verdict(reply, 'Send', 'send', [WORDS], 'https://x.com/messages/123-456')).toBe('refuse');
    expect(verdict(reply, 'Reply', 'send', [WORDS], 'https://x.com/messages/123-456')).toBe('refuse');
    expect(verdict(reply, 'Post', 'publish', [WORDS], 'https://x.com/compose/post')).toBe('refuse');
    expect(verdict(reply, 'Post', 'publish', [WORDS])).toBe('refuse');
    expect(verdict(reply, 'Reply', 'send', [WORDS], 'https://x.com/bob/status/9')).toBe('refuse');
  });

  it('after one refusal, the step is over', () => {
    expect(verdict({ ...follow, refused: true }, 'Follow', null, [], 'https://x.com/jane')).toBe('refuse');
    expect(verdict({ ...read, refused: true }, 'Posts')).toBe('refuse');
  });

  it('compares the words with spacing ignored and nothing else', () => {
    expect(holdsExactly(content(' a  b '), 'a b')).toBe(true);
    expect(holdsExactly(content('a b', ''), 'a b')).toBe(true);
    expect(holdsExactly(content('A b'), 'a b')).toBe(false);
  });
});
