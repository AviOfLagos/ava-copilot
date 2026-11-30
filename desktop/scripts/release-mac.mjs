// Makes a release of Ava.app that installed copies can update to (D8, docs/desktop-app.md §7.10):
//   out/release/Ava-<version>-mac-<arch>.zip   the signed app
//   out/release/latest-mac.json                version, file, size, SHA-256 and the signing certificate's SHA-256
//
//   pnpm release:mac                  → makes the files only
//   pnpm release:mac -- --publish     → also publishes them as the GitHub release ava-app-v<version> (gh, as the
//                                       account gh is signed in with). Publishing is his decision: only on his yes.
//
// Raise "version" in desktop/package.json first: installed copies take only a newer version. Signing ad hoc is refused,
// because an installed Ava checks an update's certificate against its own.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const here = resolve(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
const version = pkg.version;
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
const run = (command, args, options = {}) =>
  execFileSync(command, args, { stdio: ['ignore', 'pipe', 'inherit'], ...options }).toString();

// 1. Ava.app, signed as package:mac signs it
execFileSync(process.execPath, [join(here, 'scripts/package-mac.mjs')], { stdio: 'inherit' });
const app = join(here, 'out/Ava.app');

// 2. Its certificate: not ad hoc
const certs = mkdtempSync(join(tmpdir(), 'ava-release-'));
let signer;
let team = null;
try {
  execFileSync('/usr/bin/codesign', ['-d', `--extract-certificates=${join(certs, 'cert')}`, app], { stdio: 'pipe' });
  const leaf = join(certs, 'cert0');
  if (!existsSync(leaf)) {
    console.error('Ava.app is signed ad hoc: run pnpm signing:setup (or add a Developer ID) before a release.');
    process.exit(1);
  }
  signer = createHash('sha256').update(readFileSync(leaf)).digest('hex').toUpperCase();
  // A Developer ID's team, once codesign confirms Apple issued it: installed copies then also take a renewed certificate
  const info = execFileSync('/bin/sh', ['-c', 'codesign -dv "$1" 2>&1', 'sh', app], { encoding: 'utf8' });
  const claimed = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(info)?.[1] ?? null;
  if (claimed) {
    try {
      run('/usr/bin/codesign', [
        '--verify',
        `-R=anchor apple generic and certificate leaf[subject.OU] = "${claimed}"`,
        app,
      ]);
      team = claimed;
    } catch {
      team = null;
    }
  }
} finally {
  rmSync(certs, { recursive: true, force: true });
}

// 3. The zip (ditto keeps the bundle's symlinks and signature) and its manifest
const release = join(here, 'out/release');
rmSync(release, { recursive: true, force: true });
mkdirSync(release, { recursive: true });
const file = `Ava-${version}-mac-${arch}.zip`;
const zip = join(release, file);
run('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, zip]);
const sha256 = createHash('sha256').update(readFileSync(zip)).digest('hex');
const manifest = { version, arch, file, sha256, size: statSync(zip).size, signer, team };
writeFileSync(join(release, 'latest-mac.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Made ${zip}\n${JSON.stringify(manifest, null, 2)}`);

// 4. Published only when asked
if (process.argv.includes('--publish')) {
  const tag = `ava-app-v${version}`;
  // The tag goes on the commit that was built, and only one GitHub has: the release's code is the code on GitHub
  const commit = run('git', ['rev-parse', 'HEAD']).trim();
  if (run('git', ['status', '--porcelain', '--', '.']).trim()) {
    console.error('desktop/ has changes not committed: commit and push them before publishing.');
    process.exit(1);
  }
  if (!run('git', ['branch', '-r', '--contains', commit]).trim()) {
    console.error(`${commit} is not pushed: push it before publishing.`);
    process.exit(1);
  }
  run(
    'gh',
    [
      'release',
      'create',
      tag,
      zip,
      join(release, 'latest-mac.json'),
      '--target',
      commit,
      // The repository's "latest" stays the extension's
      '--latest=false',
      '--title',
      `Ava app ${version}`,
      '--notes',
      `Ava for Mac ${version}. Installed copies signed with the same certificate offer it in Settings › Updates.`,
    ],
    { stdio: 'inherit' },
  );
  console.log(`Published ${tag}.`);
} else {
  console.log('Not published. Add -- --publish to make it the GitHub release installed copies look for.');
}
