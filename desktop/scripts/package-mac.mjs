// Makes a local Ava.app from the built app (pnpm build) and the Electron already in node_modules: no packager, no
// download. It copies Electron.app, renames it and its helpers to Ava, puts dist/ in Contents/Resources/app, gives it
// the Ava icon and signs it (scripts/signing.mjs: a Developer ID certificate, else the self-signed "Ava Local Signing"
// from `pnpm signing:setup`, else ad hoc). With a Developer ID and AVA_NOTARY_PROFILE (a notarytool profile in the
// Keychain), it is also notarised and stapled. `--install` puts it in /Applications, replacing only an Ava.app this
// script made.
//
//   pnpm package:mac              → out/Ava.app
//   pnpm package:mac -- --install → also /Applications/Ava.app
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chooseIdentity } from './signing.mjs';

if (process.platform !== 'darwin') {
  console.error('Ava.app is made on a Mac only.');
  process.exit(1);
}

const here = resolve(import.meta.dirname, '..');
const repo = resolve(here, '..');
const pkg = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
const NAME = pkg.productName; // "Ava": also the folder of his settings (Application Support/Ava), as with `pnpm start`
const BUNDLE_ID = 'com.nexprove.ava';
const out = join(here, 'out');
const app = join(out, `${NAME}.app`);
const installed = `/Applications/${NAME}.app`;

const run = (command, args) => execFileSync(command, args, { stdio: ['ignore', 'pipe', 'inherit'] }).toString();
const plist = (file, key, value) => run('/usr/bin/plutil', ['-replace', key, '-string', value, file]);
const plistRead = (file, key) => {
  try {
    return run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', file]).trim();
  } catch {
    return null;
  }
};

for (const built of ['dist/main.cjs', 'dist/preload.cjs', 'dist/renderer/index.html']) {
  if (!existsSync(join(here, built))) {
    console.error(`${built} is missing: run pnpm build first.`);
    process.exit(1);
  }
}
const electron = join(here, 'node_modules/electron/dist/Electron.app');
if (!existsSync(electron)) {
  console.error('Electron is not in node_modules: run pnpm install in desktop/ first.');
  process.exit(1);
}

// 1. A fresh copy of Electron.app (ditto keeps the frameworks' symlinks)
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
run('/usr/bin/ditto', [electron, app]);
const contents = join(app, 'Contents');

// 2. The main bundle is Ava
renameSync(join(contents, 'MacOS/Electron'), join(contents, `MacOS/${NAME}`));
const info = join(contents, 'Info.plist');
plist(info, 'CFBundleExecutable', NAME);
plist(info, 'CFBundleName', NAME);
plist(info, 'CFBundleDisplayName', NAME);
plist(info, 'CFBundleIdentifier', BUNDLE_ID);
plist(info, 'CFBundleShortVersionString', pkg.version);
plist(info, 'CFBundleVersion', pkg.version);
plist(info, 'CFBundleIconFile', `${NAME}.icns`);

// 3. The helpers too: Chromium finds them as "<executable> Helper (…).app"
const frameworks = join(contents, 'Frameworks');
for (const helper of readdirSync(frameworks).filter(name => /^Electron Helper.*\.app$/.test(name))) {
  const suffix = helper.slice('Electron Helper'.length, -'.app'.length); // "", " (GPU)", " (Renderer)", " (Plugin)"
  const name = `${NAME} Helper${suffix}`;
  const from = join(frameworks, helper);
  const to = join(frameworks, `${name}.app`);
  renameSync(join(from, `Contents/MacOS/Electron Helper${suffix}`), join(from, `Contents/MacOS/${name}`));
  renameSync(from, to);
  const helperInfo = join(to, 'Contents/Info.plist');
  plist(helperInfo, 'CFBundleExecutable', name);
  plist(helperInfo, 'CFBundleName', name);
  plist(helperInfo, 'CFBundleDisplayName', name);
  const id = plistRead(helperInfo, 'CFBundleIdentifier') ?? 'com.github.Electron.helper';
  plist(helperInfo, 'CFBundleIdentifier', id.replace('com.github.Electron', BUNDLE_ID));
}

// 4. The app itself, in place of Electron's default app
const resources = join(contents, 'Resources');
rmSync(join(resources, 'default_app.asar'), { force: true });
// Its integrity entry names the asar just removed (harmless while the asar fuses are off, wrong if D8 turns them on)
run('/usr/bin/plutil', ['-remove', 'ElectronAsarIntegrity', info]);
rmSync(join(resources, 'electron.icns'), { force: true });
const appDir = join(resources, 'app');
mkdirSync(appDir, { recursive: true });
cpSync(join(here, 'dist'), join(appDir, 'dist'), { recursive: true });
// Everything is bundled into dist/ (scripts/build-main.mjs), so the app needs no node_modules
writeFileSync(
  join(appDir, 'package.json'),
  `${JSON.stringify({ name: pkg.name, productName: NAME, version: pkg.version, main: pkg.main, private: true }, null, 2)}\n`,
);

// 5. The icon, from the extension's (sips scales it; iconutil wants the full set)
const iconset = join(out, `${NAME}.iconset`);
mkdirSync(iconset);
const source = join(repo, 'public/icon-128.png');
for (const size of [16, 32, 64, 128, 256, 512]) {
  run('/usr/bin/sips', ['-z', String(size), String(size), source, '--out', join(iconset, `icon_${size}x${size}.png`)]);
  if (size <= 256) {
    const double = size * 2;
    run('/usr/bin/sips', [
      '-z',
      String(double),
      String(double),
      source,
      '--out',
      join(iconset, `icon_${size}x${size}@2x.png`),
    ]);
  }
}
run('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', join(resources, `${NAME}.icns`)]);
rmSync(iconset, { recursive: true, force: true });

// 6. Signed: Apple Silicon runs nothing unsigned, and the renamed files broke Electron's own signature
const identity = chooseIdentity();
const developerId = identity.kind === 'developer-id' || identity.name.startsWith('Developer ID Application:');
run('/usr/bin/codesign', [
  '--force',
  '--deep',
  '--sign',
  identity.sign,
  ...(process.env.AVA_SIGN_KEYCHAIN ? ['--keychain', process.env.AVA_SIGN_KEYCHAIN] : []),
  // Apple's notary needs the hardened runtime and a secure timestamp; Electron needs its JIT allowed under it
  ...(developerId
    ? ['--options', 'runtime', '--timestamp', '--entitlements', join(here, 'scripts/entitlements.mac.plist')]
    : []),
  app,
]);
run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
console.log(`Made ${app}, signed ${identity.kind === 'ad hoc' ? 'ad hoc' : `with "${identity.name}"`}`);

// 7. Notarised, when he has a Developer ID and a notarytool profile (xcrun notarytool store-credentials)
const profile = process.env.AVA_NOTARY_PROFILE;
if (developerId && profile) {
  const zip = join(out, `${NAME}-notarize.zip`);
  run('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, zip]);
  run('/usr/bin/xcrun', ['notarytool', 'submit', zip, '--keychain-profile', profile, '--wait']);
  run('/usr/bin/xcrun', ['stapler', 'staple', app]);
  rmSync(zip, { force: true });
  console.log('Notarised and stapled.');
} else if (developerId) {
  console.log('Not notarised: set AVA_NOTARY_PROFILE to a notarytool profile to do it.');
}

if (process.argv.includes('--install')) {
  if (existsSync(installed)) {
    const id = plistRead(join(installed, 'Contents/Info.plist'), 'CFBundleIdentifier');
    if (id !== BUNDLE_ID) {
      console.error(`${installed} is not an Ava.app this script made (${id ?? 'no bundle id'}): left as it is.`);
      process.exit(1);
    }
  }
  // Copied next to it first, so a failed copy leaves the Ava.app he had
  const fresh = `/Applications/.${NAME}.new.app`;
  rmSync(fresh, { recursive: true, force: true });
  run('/usr/bin/ditto', [app, fresh]);
  rmSync(installed, { recursive: true, force: true });
  renameSync(fresh, installed);
  console.log(`Installed ${installed}`);
}
