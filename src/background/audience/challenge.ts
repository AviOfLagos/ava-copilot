/**
 * Signs that the platform pushed back: a check, a warning, a limit, a lock or a sign-in wall. Any of them stops the
 * workspace's run until his click (docs/audience-builder.md, "Never"). Plain text matching on what the run saw and
 * reported; it errs toward stopping.
 */

const CHALLENGE_PATTERNS: [RegExp, string][] = [
  [
    /\bcaptcha\b|arkose|are you (a )?human|verify (that )?you('| a)re (a )?human|prove you('| a)re human/i,
    'a human check',
  ],
  [
    /unusual activity|suspicious activity|automated behaviou?r|automated activity|we noticed some unusual/i,
    'an unusual-activity warning',
  ],
  [/rate limit|too many requests|try again later|you('| a)re doing that too (much|often)|slow down/i, 'a rate limit'],
  [
    /limit (has been )?reached|reached (the|your) (daily |weekly )?limit|follow limit|weekly invitation limit/i,
    'a limit reached',
  ],
  [
    /account (is |has been )?(temporarily )?(locked|restricted|suspended)|your account is limited/i,
    'a locked or limited account',
  ],
  [/\bsign in\b|\blog in\b|\bsign up\b to/i, 'a sign-in page'],
  [/confirm (it'?s|your) (you|identity)|verification code|verify your (identity|phone|email)/i, 'an identity check'],
];

/** What was seen, in a few words, or null. `text` is what the run reported and any page text it carried. */
export function challengeIn(text: string): string | null {
  // The run's own marker comes first: it says plainly what it saw
  const marked = /CHALLENGE:\s*([^\n]{0,200})/.exec(text);
  if (marked) return marked[1]!.trim() || 'a check from the platform';
  for (const [pattern, label] of CHALLENGE_PATTERNS) if (pattern.test(text)) return label;
  return null;
}

/** Whether a profile shows that the account blocked us, or that we muted it. */
export function blockedOrMuted(text: string): 'blocked' | 'muted' | null {
  if (/NOT DONE:\s*blocked\b|you(['’]| a)re blocked|blocked you|has blocked|you have been blocked/i.test(text))
    return 'blocked';
  if (/NOT DONE:\s*muted\b|you muted|you have muted|\bunmute\b|account is muted/i.test(text)) return 'muted';
  return null;
}
