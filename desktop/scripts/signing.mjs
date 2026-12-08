// Which certificate Ava.app is signed with (D8, docs/desktop-app.md §7.10), in this order:
//   1. AVA_SIGN_IDENTITY, when set (a name or SHA-1 from `security find-identity -v -p codesigning`)
//   2. a "Developer ID Application: …" certificate in the Keychain (Apple's: Gatekeeper and notarization accept it)
//   3. "Ava Local Signing", the self-signed certificate `pnpm signing:setup` makes: macOS keeps Ava's permissions from
//      one build to the next, and updates can be checked against it
//   4. ad hoc ("-"): runs on this Mac only, and takes no updates
// AVA_SIGN_KEYCHAIN names a keychain file to look in instead of the usual ones (a build machine's, or a test's).
import { execFileSync } from 'node:child_process';

export const LOCAL_IDENTITY = 'Ava Local Signing';

const run = (command, args) => execFileSync(command, args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();

/** Code-signing identities in the Keychain (or `keychain`), with their SHA-1, including self-signed ones. */
export function identities(keychain, { valid = false } = {}) {
  // -v: only those codesign can sign with (a self-signed one must be trusted for code signing first)
  const text = run('/usr/bin/security', [
    'find-identity',
    ...(valid ? ['-v'] : []),
    '-p',
    'codesigning',
    ...(keychain ? [keychain] : []),
  ]);
  const found = new Map();
  for (const line of text.split('\n')) {
    const match = /^\s*\d+\)\s+([0-9A-F]{40})\s+"(.+)"/.exec(line);
    if (match) found.set(match[2], match[1]);
  }
  return [...found].map(([name, sha1]) => ({ name, sha1 }));
}

/** The identity to sign with: { sign: name or SHA-1 or '-', kind: 'chosen' | 'developer-id' | 'local' | 'ad hoc' }. */
export function chooseIdentity({ env = process.env, keychain = env.AVA_SIGN_KEYCHAIN } = {}) {
  if (env.AVA_SIGN_IDENTITY) return { sign: env.AVA_SIGN_IDENTITY, kind: 'chosen', name: env.AVA_SIGN_IDENTITY };
  let all = [];
  let present = [];
  try {
    all = identities(keychain, { valid: true });
    present = identities(keychain);
  } catch {
    all = [];
  }
  if (!all.some(item => item.name === LOCAL_IDENTITY) && present.some(item => item.name === LOCAL_IDENTITY)) {
    console.warn(`"${LOCAL_IDENTITY}" is not trusted for code signing yet: run pnpm signing:setup again.`);
  }
  const developerId = all.find(item => item.name.startsWith('Developer ID Application:'));
  if (developerId) return { sign: developerId.sha1, kind: 'developer-id', name: developerId.name };
  const local = all.find(item => item.name === LOCAL_IDENTITY);
  if (local) return { sign: local.sha1, kind: 'local', name: local.name };
  return { sign: '-', kind: 'ad hoc', name: 'ad hoc' };
}

/** An app's designated requirement (what macOS remembers its permissions against), or null when unsigned or absent. */
export function designatedRequirement(app) {
  try {
    const text = execFileSync('/usr/bin/codesign', ['-d', '-r-', app], { stdio: ['ignore', 'pipe', 'pipe'] });
    const match = /designated => (.+)/.exec(text.toString());
    return match ? match[1].trim() : null;
  } catch {
    return null;
  }
}

/**
 * Whether installing `fresh` over `installed` keeps what macOS let Ava do (microphone, Calendar, other apps' data,
 * background items). macOS ties those to the designated requirement: an ad hoc one names the build's own hash, so
 * every build is a stranger and he is asked again; a certificate's stays the same from build to build.
 *   keep      same requirement: nothing is asked again
 *   once      a new requirement that will hold (first certificate build): macOS asks one last time
 *   every     ad hoc: macOS asks again after this update and every later one
 *   downgrade the installed app has a certificate and this build would not: refused unless forced
 */
export function permissionsVerdict(installed, fresh) {
  const adHoc = requirement => !requirement || /\bcdhash\b/.test(requirement);
  if (adHoc(fresh)) return installed && !adHoc(installed) ? 'downgrade' : 'every';
  return installed === fresh ? 'keep' : 'once';
}
