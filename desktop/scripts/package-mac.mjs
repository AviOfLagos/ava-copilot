// Makes a local Ava.app from the built app (pnpm build) and the Electron already in node_modules: no packager, no
// download. It copies Electron.app, renames it and its helpers to Ava, puts dist/ in Contents/Resources/app and Ava
// Brain in Contents/Resources/brain (docs/desktop-app.md §7.11: built here, run by the app with its own Node), gives it
// the Ava icon and signs it (scripts/signing.mjs: a Developer ID certificate, else the self-signed "Ava Local Signing"
// from `pnpm signing:setup`, else ad hoc). With a Developer ID and AVA_NOTARY_PROFILE (a notarytool profile in the
// Keychain), it is also notarised and stapled. `--install` puts it in /Applications, replacing only an Ava.app this
// script made.
//
//   pnpm package:mac              → out/Ava.app
//   pnpm package:mac -- --install → also /Applications/Ava.app
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pruneBrainModules } from './brain-prune.mjs';
import { chooseIdentity, designatedRequirement, permissionsVerdict } from './signing.mjs';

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

for (const built of ['dist/main.cjs', 'dist/preload.cjs', 'dist/watch.cjs', 'dist/renderer/index.html']) {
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

// 4b. Ava Brain, built from companion/ and carried inside the app: nothing to install apart, no Node needed on the Mac
const companion = join(repo, 'companion');
if (!existsSync(join(companion, 'node_modules/eve/bin/eve.js'))) {
  console.error('Ava Brain’s packages are not installed: run pnpm install in companion/ first.');
  process.exit(1);
}
const node = (args, cwd = companion) =>
  execFileSync(process.execPath, args, {
    cwd,
    stdio: ['ignore', 'pipe', 'inherit'],
    // eve reports usage to Vercel unless told not to
    env: { ...process.env, EVE_TELEMETRY_DISABLED: '1' },
  });
node(['scripts/build.mjs']);
node(['node_modules/eve/bin/eve.js', 'build', '--skip-sandbox-prewarm']);
// Its packages for running only, in a flat node_modules with no links out of the app, from the same lockfile
const stage = join(out, 'brain-stage');
mkdirSync(stage, { recursive: true });
for (const file of ['package.json', 'pnpm-lock.yaml', '.npmrc']) cpSync(join(companion, file), join(stage, file));
execFileSync(
  'pnpm',
  ['install', '--prod', '--frozen-lockfile', '--prefer-offline', '--ignore-scripts', '--config.node-linker=hoisted'],
  { cwd: stage, stdio: ['ignore', 'ignore', 'inherit'] },
);
const brainDir = join(resources, 'brain');
mkdirSync(brainDir, { recursive: true });
cpSync(join(companion, 'package.json'), join(brainDir, 'package.json'));
// dist: Ava Brain; agent and .output: the eve agent, its source and its build (eve start reads both); sandbox: the
// Dockerfile of the sandbox image
for (const dir of ['dist', 'agent', '.output', 'sandbox']) {
  cpSync(join(companion, dir), join(brainDir, dir), { recursive: true });
}
cpSync(join(stage, 'node_modules'), join(brainDir, 'node_modules'), { recursive: true, verbatimSymlinks: true });
// The command shims name the staging folder; Ava runs eve's own script instead
rmSync(join(brainDir, 'node_modules/.bin'), { recursive: true, force: true });
rmSync(stage, { recursive: true, force: true });
// The speech runtime (docs/desktop-voice.md, V2) ships every platform's library; this app runs on this Mac's only
const onnxBin = join(brainDir, 'node_modules/onnxruntime-node/bin/napi-v6');
if (existsSync(onnxBin)) {
  for (const platform of readdirSync(onnxBin)) {
    for (const arch of readdirSync(join(onnxBin, platform))) {
      if (platform !== 'darwin' || arch !== process.arch) rmSync(join(onnxBin, platform, arch), { recursive: true });
    }
  }
}
// What it never loads (scripts/brain-prune.mjs), then proof that what it does load still loads from what is left
const pruned = pruneBrainModules(join(brainDir, 'node_modules'));
console.log(`Ava Brain: ${Math.round(pruned.bytes / 1048576)} MB it never loads left out`);
execFileSync(
  process.execPath,
  [
    '--input-type=module',
    '-e',
    "await import('onnxruntime-node'); await import('@huggingface/transformers'); await import('phonemizer');",
  ],
  { cwd: brainDir, stdio: ['ignore', 'ignore', 'inherit'] },
);

// 4b2. The Mac's own speech recognition (docs/desktop-voice.md, V5): a small helper, built here from its Swift source
// with the Mac's own compiler. A Mac without Xcode's command-line tools builds the app without it; Ava Brain's model
// writes his words down there
const listenHelper = join(resources, 'bin', 'ava-listen');
mkdirSync(dirname(listenHelper), { recursive: true });
try {
  execFileSync(
    '/usr/bin/swiftc',
    ['-O', '-parse-as-library', join(here, 'native/ava-listen.swift'), '-o', listenHelper],
    {
      stdio: ['ignore', 'ignore', 'inherit'],
    },
  );
} catch {
  console.warn('The listening helper was not built (no Swift compiler): Ava Brain’s model will write his words down.');
}

// 4c. What macOS shows when it asks for him, in Ava's name (Ava Brain runs as Ava's child), and the ava:// link
plist(info, 'NSMicrophoneUsageDescription', 'Ava listens when you talk to it.');
// SpeechTranscriber did not ask on macOS 26.7, but a later macOS may: then this is what it shows
plist(
  info,
  'NSSpeechRecognitionUsageDescription',
  'Ava writes down what you say on this Mac. Nothing is sent anywhere.',
);
plist(info, 'NSCalendarsUsageDescription', 'Ava reads your calendar to know your meetings. It never changes it.');
plist(
  info,
  'NSCalendarsFullAccessUsageDescription',
  'Ava reads your calendar to know your meetings. It never changes it.',
);
plist(info, 'NSDocumentsFolderUsageDescription', 'Ava keeps the files it makes for you in Documents › Ava.');
run('/usr/bin/plutil', [
  '-replace',
  'CFBundleURLTypes',
  '-json',
  JSON.stringify([{ CFBundleURLName: BUNDLE_ID, CFBundleURLSchemes: ['ava'] }]),
  info,
]);

// 4d. Kept only so the app can unregister the SMAppService job builds before 2026-12-09 registered from it: macOS
// pinned that job to the build that made it and killed it after each update. The watcher is now a plain LaunchAgent
// written by the app (src/main/watcher-agent.ts).
// Ava's watcher (src/main/watch.ts): a job macOS keeps running once Settings › Startup registers it, which opens
// Ava again if it stops without being quit. Ava's own program runs it as plain Node (no app, no Dock icon, nothing
// macOS takes for Ava); the script is found from the program's own path, since the plist cannot know where Ava is
const agents = join(contents, 'Library', 'LaunchAgents');
mkdirSync(agents, { recursive: true });
const watcherPlist = join(agents, 'com.nexprove.ava.keepalive.plist');
writeFileSync(
  watcherPlist,
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.nexprove.ava.keepalive</string>
  <key>BundleProgram</key><string>Contents/MacOS/${NAME}</string>
  <key>ProgramArguments</key><array><string>Contents/MacOS/${NAME}</string><string>-e</string><string>require(require('path').join(process.execPath, '..', '..', 'Resources', 'app', 'dist', 'watch.cjs'))</string></array>
  <key>EnvironmentVariables</key><dict><key>ELECTRON_RUN_AS_NODE</key><string>1</string></dict>
  <key>AssociatedBundleIdentifiers</key><array><string>${BUNDLE_ID}</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ProcessType</key><string>Background</string>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
</dict>
</plist>
`,
);
run('/usr/bin/plutil', ['-lint', watcherPlist]);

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
// Ava Brain's native modules sit under Resources, where --deep does not reach: each is signed first, the same way, so
// a Developer ID build notarises and the hardened runtime loads them
const signArgs = [
  '--force',
  '--sign',
  identity.sign,
  ...(process.env.AVA_SIGN_KEYCHAIN ? ['--keychain', process.env.AVA_SIGN_KEYCHAIN] : []),
  ...(developerId ? ['--options', 'runtime', '--timestamp'] : []),
];
const natives = run('/usr/bin/find', [brainDir, '-type', 'f', '(', '-name', '*.node', '-o', '-name', '*.dylib', ')'])
  .split('\n')
  .filter(Boolean);
// The listening helper is under Resources too
if (existsSync(listenHelper)) natives.push(listenHelper);
for (const file of natives) run('/usr/bin/codesign', [...signArgs, file]);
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

// 8. Whether macOS keeps Ava's permissions over this build (scripts/signing.mjs): an ad hoc build is a new app to
// macOS each time, so he is asked again for the microphone, Calendar, other apps' data and background items
const setup = `cd "${here}" && pnpm signing:setup`;
const verdict = permissionsVerdict(
  existsSync(installed) ? designatedRequirement(installed) : null,
  designatedRequirement(app),
);
if (verdict === 'every' || verdict === 'downgrade') {
  console.warn(
    [
      '',
      '!! Signed ad hoc: after every update macOS forgets what Ava may use and asks again (microphone, Calendar,',
      '!! other apps’ data, background items). Make the signing certificate once on this Mac (asks for the password):',
      `!!   ${setup}`,
      '',
    ].join('\n'),
  );
}

if (process.argv.includes('--install')) {
  if (existsSync(installed)) {
    const id = plistRead(join(installed, 'Contents/Info.plist'), 'CFBundleIdentifier');
    if (id !== BUNDLE_ID) {
      console.error(`${installed} is not an Ava.app this script made (${id ?? 'no bundle id'}): left as it is.`);
      process.exit(1);
    }
  }
  // The installed Ava has a certificate and this one would not: installing would make macOS forget his permissions
  if (verdict === 'downgrade' && process.env.AVA_ALLOW_AD_HOC_INSTALL !== '1') {
    console.error(
      `Not installed: ${installed} is signed with a certificate and this build is ad hoc (the certificate is not in this Keychain or not trusted). Run ${setup}, or set AVA_ALLOW_AD_HOC_INSTALL=1 to install anyway.`,
    );
    process.exit(1);
  }
  // Copied next to it first, so a failed copy leaves the Ava.app he had
  const fresh = `/Applications/.${NAME}.new.app`;
  rmSync(fresh, { recursive: true, force: true });
  run('/usr/bin/ditto', [app, fresh]);
  rmSync(installed, { recursive: true, force: true });
  renameSync(fresh, installed);
  console.log(`Installed ${installed}`);
  console.log(
    {
      keep: 'macOS keeps Ava’s permissions: same signature as the Ava it replaced.',
      once: 'New signature: macOS asks for Ava’s permissions one last time, then keeps them for every later build.',
      every: 'Ad hoc: macOS asks for Ava’s permissions again.',
      downgrade: 'Ad hoc over a signed Ava: macOS asks for Ava’s permissions again.',
    }[verdict],
  );
}
