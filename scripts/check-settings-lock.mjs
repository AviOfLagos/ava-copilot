#!/usr/bin/env node
// The settings lock only grows (docs/settings.md): a key an earlier build used is never taken out of
// src/shared/lib/protocol/settings-ledger.lock.json. Compares it with the base branch's copy (argument or
// $SETTINGS_LOCK_BASE, default origin/feat/restyle); passes when the base has no lock yet.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const LOCK = 'src/shared/lib/protocol/settings-ledger.lock.json';
const base = process.argv[2] ?? process.env.SETTINGS_LOCK_BASE ?? 'origin/feat/restyle';

let before;
try {
  before = JSON.parse(
    execFileSync('git', ['show', `${base}:${LOCK}`], { stdio: ['ignore', 'pipe', 'ignore'] }).toString(),
  );
} catch {
  console.log(`No settings lock on ${base} yet: nothing to compare.`);
  process.exit(0);
}
const now = JSON.parse(readFileSync(LOCK, 'utf8'));
const removed = [];
for (const [store, keys] of Object.entries(before.keys ?? {})) {
  for (const key of keys) if (!(now.keys?.[store] ?? []).includes(key)) removed.push(`${store} ${key}`);
}
if (now.version < before.version) removed.push(`version ${before.version} → ${now.version}`);
if (removed.length) {
  console.error(`The settings lock lost entries compared with ${base}:\n  ${removed.join('\n  ')}`);
  console.error(
    'Keys are never taken out of the lock: declare a migration or a retirement instead (docs/settings.md).',
  );
  process.exit(1);
}
console.log(`Settings lock: nothing removed compared with ${base}.`);
