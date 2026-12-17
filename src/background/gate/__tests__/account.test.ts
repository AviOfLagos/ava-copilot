import { describe, expect, it } from 'vitest';
import { accountName, accountSiteOf, accountsShown, accountVerdict } from '../account';
import type { AccountRaw } from '../account';

const raw = (url: string, labels: string[], signedOut = false): AccountRaw => ({ url, labels, signedOut });

describe('accountSiteOf', () => {
  it('covers X, LinkedIn, Instagram, YouTube, Gmail, Calendar and Slack, and nothing else', () => {
    expect(accountSiteOf('https://x.com/compose/post')).toBe('x');
    expect(accountSiteOf('https://twitter.com/home')).toBe('x');
    expect(accountSiteOf('https://www.linkedin.com/feed/')).toBe('linkedin');
    expect(accountSiteOf('https://www.instagram.com/')).toBe('instagram');
    expect(accountSiteOf('https://studio.youtube.com/channel/x')).toBe('youtube');
    expect(accountSiteOf('https://mail.google.com/mail/u/0/')).toBe('google');
    expect(accountSiteOf('https://calendar.google.com/calendar/r')).toBe('google');
    expect(accountSiteOf('https://acme.slack.com/messages')).toBe('slack');
    expect(accountSiteOf('https://app.slack.com/client/T1/C1')).toBe('slack');
    expect(accountSiteOf('https://mail.example/compose')).toBeNull();
    expect(accountSiteOf('https://notx.com/')).toBeNull();
    expect(accountSiteOf('https://docs.google.com/document/d/1')).toBe('google');
    expect(accountSiteOf('https://accounts.google.com/signin')).toBeNull();
    expect(accountSiteOf('https://google.com.evil.example/')).toBeNull();
    expect(accountSiteOf('not a url')).toBeNull();
  });
});

describe('the account each site shows (#43)', () => {
  it('X: the handle in the account switcher', () => {
    const page = raw('https://x.com/home', ['Sample Co @sampleco']);
    expect(accountsShown('x', page)).toEqual(['sampleco']);
    expect(accountVerdict('x', '@sampleco', page)).toEqual({ state: 'ok' });
    expect(accountVerdict('x', '@otherco', page)).toEqual({ state: 'other', shown: 'sampleco' });
    expect(accountVerdict('x', '@sampleco', raw('https://x.com/', [], true))).toEqual({ state: 'signed_out' });
  });

  it('LinkedIn: the person, or the company page whose admin page it is on', () => {
    const feed = raw('https://www.linkedin.com/feed/', ['Photo of Sam Example']);
    expect(accountVerdict('linkedin', 'Sam Example', feed)).toEqual({ state: 'ok' });
    // The workspace posts as a page, but this is the person's own feed: a name is not exact, the user checks it once
    expect(accountVerdict('linkedin', 'sample-co', feed)).toEqual({ state: 'unknown', shown: 'sam example' });
    const admin = raw('https://www.linkedin.com/company/sample-co/admin/feed/posts/', ['Photo of Sam Example']);
    expect(accountVerdict('linkedin', 'sample-co', admin)).toEqual({ state: 'ok' });
    // Another company's admin page is not this workspace's page
    const another = raw('https://www.linkedin.com/company/other-co/admin/', ['Photo of Sam Example']);
    expect(accountVerdict('linkedin', 'sample-co', another).state).not.toBe('ok');
  });

  it('Instagram: the profile picture of the signed-in user', () => {
    const page = raw('https://www.instagram.com/', ["sampleco's profile picture"]);
    expect(accountVerdict('instagram', '@sampleco', page)).toEqual({ state: 'ok' });
    expect(accountVerdict('instagram', '@otherco', page).state).toBe('other');
    expect(accountVerdict('instagram', 'sampleco', raw('https://www.instagram.com/', [], true)).state).toBe(
      'signed_out',
    );
  });

  it('YouTube: the channel handle or name', () => {
    expect(accountVerdict('youtube', '@samplechannel', raw('https://studio.youtube.com/', ['@samplechannel']))).toEqual(
      {
        state: 'ok',
      },
    );
    expect(accountVerdict('youtube', 'Sample Channel', raw('https://studio.youtube.com/', ['Sample Channel']))).toEqual(
      {
        state: 'ok',
      },
    );
    expect(accountVerdict('youtube', '@samplechannel', raw('https://studio.youtube.com/', ['@another'])).state).toBe(
      'unknown',
    );
  });

  it('Gmail and Calendar: the email in the Google Account button', () => {
    const page = raw('https://mail.google.com/mail/u/0/', ['Google Account: Sam Example (sam@example.com)']);
    expect(accountVerdict('google', 'sam@example.com', page)).toEqual({ state: 'ok' });
    expect(accountVerdict('google', 'SAM@example.com', page)).toEqual({ state: 'ok' });
    expect(accountVerdict('google', 'team@example.org', page)).toEqual({ state: 'other', shown: 'sam@example.com' });
    const calendar = raw('https://calendar.google.com/calendar/r', ['Google Account: Sam (team@example.org)']);
    expect(accountVerdict('google', 'team@example.org', calendar)).toEqual({ state: 'ok' });
  });

  it('Slack: the workspace, by its address or its name', () => {
    expect(accountVerdict('slack', 'acme.slack.com', raw('https://acme.slack.com/messages', []))).toEqual({
      state: 'ok',
    });
    expect(accountVerdict('slack', 'Acme', raw('https://app.slack.com/client/T1', ['Acme']))).toEqual({ state: 'ok' });
    expect(accountVerdict('slack', 'acme', raw('https://other.slack.com/messages', [])).state).toBe('unknown');
    // The workspace's address against a display name written another way: checked by the user, never refused forever
    expect(accountVerdict('slack', 'acme.slack.com', raw('https://app.slack.com/client/T1', ['Acme HQ'])).state).toBe(
      'unknown',
    );
  });

  it('a site the page says nothing about is unknown, and no account set means nothing to check', () => {
    expect(accountVerdict('x', '@sampleco', raw('https://x.com/home', []))).toEqual({ state: 'unknown' });
    expect(accountVerdict('x', '@sampleco', null)).toEqual({ state: 'unknown' });
    expect(accountVerdict('x', undefined, raw('https://x.com/home', ['@someone']))).toEqual({ state: 'ok' });
    expect(accountVerdict('x', '  ', null)).toEqual({ state: 'ok' });
  });

  it('a sign-in form wins, and two identities on one page are the wrong account (except a LinkedIn admin page)', () => {
    expect(accountVerdict('x', '@sampleco', raw('https://x.com/', ['@sampleco'], true)).state).toBe('signed_out');
    expect(accountVerdict('x', '@sampleco', raw('https://x.com/', ['@sampleco', '@someone']))).toEqual({
      state: 'other',
      shown: 'someone',
    });
    expect(
      accountVerdict(
        'google',
        'sam@example.com',
        raw('https://mail.google.com/', ['(sam@example.com) (x@example.org)']),
      ).state,
    ).toBe('other');
    // The person and a company page are a pair only on that page's admin pages
    const feed = raw('https://www.linkedin.com/feed/', ['Photo of Sam Example', 'Sample Co']);
    expect(accountVerdict('linkedin', 'Sample Co', feed).state).toBe('unknown');
  });

  it('a page with a label too long to read never passes, even when another label matches', () => {
    const page = { ...raw('https://www.youtube.com/', ['@sampleco']), dropped: '400:1a2b3c4d' };
    expect(accountVerdict('youtube', '@sampleco', page)).toEqual({ state: 'unknown', unreadable: '400:1a2b3c4d' });
    expect(accountVerdict('youtube', '@sampleco', { ...page, dropped: '' })).toEqual({ state: 'ok' });
    // ...and never turns a refusal into a question
    const other = { ...raw('https://x.com/home', ['Other Co @otherco']), dropped: '400:1a2b3c4d' };
    expect(accountVerdict('x', '@sampleco', other)).toEqual({ state: 'other', shown: 'otherco' });
  });

  it('X reads the handle, not an @ in the display name', () => {
    expect(accountVerdict('x', '@jane', raw('https://x.com/', ['Jane (@janecorp) @jane']))).toEqual({ state: 'ok' });
  });

  it('names a handle with its @', () => {
    expect(accountName('x', 'sampleco')).toBe('@sampleco');
    expect(accountName('google', 'sam@example.com')).toBe('sam@example.com');
  });
});
