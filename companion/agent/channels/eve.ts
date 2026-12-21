import { createHash, timingSafeEqual } from 'node:crypto';
import { ForbiddenError } from 'eve/channels/auth';
import { eveChannel } from 'eve/channels/eve';
import type { EveAuthFn } from 'eve/channels/eve';

/**
 * Only Ava Brain talks to this eve process: it holds the per-boot secret, and it never sends an Origin
 * (a browser always would). The extension speaks to Ava Brain, which checks its pairing token and origin.
 */

const PROFILE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function sameSecret(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

const aviBrainOnly: EveAuthFn = async request => {
  const expected = process.env.AVI_BRAIN_EVE_SECRET;
  // Started without a secret: nobody gets in
  if (!expected) throw new ForbiddenError({ code: 'not_configured', message: 'Not started by Ava Brain.' });
  if (request.headers.get('origin') !== null) throw new ForbiddenError({ code: 'origin', message: 'Not allowed.' });
  const header = request.headers.get('authorization') ?? '';
  const given = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
  if (!given || !sameSecret(given, expected)) return null;
  const profileId = request.headers.get('x-avi-profile');
  const attributes: Record<string, string> = {};
  if (profileId && PROFILE_ID.test(profileId)) attributes.profileId = profileId;
  // `eve eval` (companion/evals) reads the agent's info before it starts; Ava Brain never sets this, and the caller
  // already holds the secret, so it only ever shows these instructions to the offline evals
  const allowAgentInfo = process.env.AVI_BRAIN_EVALS === '1' ? true : undefined;
  return { authenticator: 'avi-brain', principalId: 'avi', principalType: 'user', attributes, allowAgentInfo };
};

export default eveChannel({ auth: [aviBrainOnly] });
