import type { ActionKind, AudiencePlatform } from '@extension/storage';

/**
 * What each platform's own published rules let Ava do (docs/audience-builder.md, checked 2026-12-21). This table is
 * code on purpose: no setting, page or model output can widen it. A platform is added or loosened here only after
 * reading its rules, with the source in `source`.
 *
 * - `discover`: whether Ava may read the platform's search and following pages itself ('browser'), or people enter
 *   the queue only when he adds them ('none').
 * - `acts`: 'browser' — Ava clicks the one approved follow/like/reply in its agent window; 'hand-off' — Ava only opens
 *   the page and he clicks himself.
 * - `unattended`: the actions that may run without his tick when free fire is on. Empty means free fire stays locked.
 */
export interface PlatformPolicy {
  name: string;
  host: string;
  discover: 'browser' | 'none';
  acts: 'browser' | 'hand-off';
  unattended: readonly ActionKind[];
  // One line he reads next to the platform, and where it comes from
  rule: string;
  source: string;
}

export const PLATFORM_POLICIES: Record<AudiencePlatform, PlatformPolicy> = {
  x: {
    name: 'X',
    host: 'x.com',
    discover: 'browser',
    acts: 'browser',
    unattended: [],
    rule: "X's automation rules do not allow automated following, and replies only when the person asked. Every follow, like and reply waits for your tick.",
    source: 'https://help.x.com/en/rules-and-policies/x-automation',
  },
  linkedin: {
    name: 'LinkedIn',
    host: 'linkedin.com',
    discover: 'none',
    acts: 'hand-off',
    unattended: [],
    rule: 'LinkedIn does not allow software that reads or acts on its pages for you. Ava only opens the page; you click.',
    source: 'https://www.linkedin.com/help/linkedin/answer/90586',
  },
};

export const policyOf = (platform: AudiencePlatform): PlatformPolicy => PLATFORM_POLICIES[platform];

/** Whether free fire can be switched on for these platforms: every one of them must allow some unattended action. */
export function freeFireAllowed(
  platforms: readonly AudiencePlatform[],
  policies: Record<AudiencePlatform, PlatformPolicy> = PLATFORM_POLICIES,
): boolean {
  return platforms.length > 0 && platforms.every(platform => policies[platform].unattended.length > 0);
}

/** Whether this action may run without his tick: free fire on, and the platform's rules allow this kind alone. */
export function runsUnattended(
  kind: ActionKind,
  platform: AudiencePlatform,
  freeFire: boolean,
  policies: Record<AudiencePlatform, PlatformPolicy> = PLATFORM_POLICIES,
): boolean {
  return freeFire && policies[platform].acts === 'browser' && policies[platform].unattended.includes(kind);
}

/** The platform an address belongs to, or null. Only the platform's own host and its subdomains. */
export function platformOfUrl(url: string): AudiencePlatform | null {
  let host: string;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return null;
    host = parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
  for (const [platform, policy] of Object.entries(PLATFORM_POLICIES)) {
    if (host === policy.host || host.endsWith(`.${policy.host}`)) return platform as AudiencePlatform;
  }
  // x.com is also reached as twitter.com
  if (host === 'twitter.com' || host.endsWith('.twitter.com')) return 'x';
  return null;
}
