// Makes "Ava Local Signing", a self-signed code-signing certificate, in the login Keychain (D8). Ava.app signed with
// it keeps its macOS permissions (microphone, screen recording) from one build to the next, and can take updates
// signed with the same certificate. It is not Apple's: Gatekeeper still asks once for a copy that came from elsewhere.
//
//   pnpm signing:setup                          → login Keychain (once per Mac; keep the certificate for every build)
//   pnpm signing:setup -- --keychain <file>     → another keychain (tests); its certificate is not trusted, so
//                                                 codesign cannot use it yet
//
// codesign signs only with a certificate trusted for code signing, so the last step asks macOS to trust this one for
// that, for his user only: macOS shows its own password dialog, and he types his password there (never here).
//
// The private key never leaves the Keychain: the files made on the way are in a temporary folder, removed at the end.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { identities, LOCAL_IDENTITY } from './signing.mjs';

if (process.platform !== 'darwin') {
  console.error('This is for a Mac.');
  process.exit(1);
}

const at = process.argv.indexOf('--keychain');
const keychain = at > 0 ? process.argv[at + 1] : null;
const run = (command, args) => execFileSync(command, args, { stdio: ['ignore', 'pipe', 'inherit'] }).toString();

const trust = certFile => {
  console.log('macOS now asks for your password to trust the certificate for signing code (your user only).');
  // Trusted for code signing only, not for websites or mail
  run('/usr/bin/security', ['add-trusted-cert', '-r', 'trustRoot', '-p', 'codeSign', certFile]);
};
const valid = () =>
  run('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning']).includes(`"${LOCAL_IDENTITY}"`);

if (identities(keychain ?? undefined).some(item => item.name === LOCAL_IDENTITY)) {
  if (keychain || valid()) {
    console.log(`"${LOCAL_IDENTITY}" is already there: nothing to do.`);
    process.exit(0);
  }
  // Made before, but its trust was not given (the dialog was cancelled): ask again, with the same certificate
  const dir = mkdtempSync(join(tmpdir(), 'ava-signing-'));
  try {
    const pem = join(dir, 'cert.pem');
    writeFileSync(pem, run('/usr/bin/security', ['find-certificate', '-c', LOCAL_IDENTITY, '-p']));
    trust(pem);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  console.log(`"${LOCAL_IDENTITY}" is trusted for signing code now.`);
  process.exit(0);
}

const dir = mkdtempSync(join(tmpdir(), 'ava-signing-'));
try {
  const config = join(dir, 'cert.cnf');
  writeFileSync(
    config,
    [
      '[req]',
      'distinguished_name = dn',
      'x509_extensions = ext',
      'prompt = no',
      '[dn]',
      `CN = ${LOCAL_IDENTITY}`,
      '[ext]',
      'basicConstraints = critical, CA:false',
      'keyUsage = critical, digitalSignature',
      'extendedKeyUsage = critical, codeSigning',
    ].join('\n'),
  );
  const key = join(dir, 'key.pem');
  const cert = join(dir, 'cert.pem');
  const p12 = join(dir, 'ava.p12');
  // Ten years: a new certificate would make macOS ask for Ava's permissions again
  run(
    '/usr/bin/openssl',
    ['req', '-x509', '-newkey', 'rsa:3072', '-nodes', '-keyout', key, '-out', cert].concat([
      '-days',
      '3650',
      '-config',
      config,
    ]),
  );
  // A one-time password only to carry the pair into the Keychain
  const pass = randomBytes(24).toString('hex');
  run('/usr/bin/openssl', ['pkcs12', '-export', '-inkey', key, '-in', cert, '-out', p12, '-passout', `pass:${pass}`]);
  run('/usr/bin/security', [
    'import',
    p12,
    ...(keychain ? ['-k', keychain] : []),
    '-P',
    pass,
    // codesign may use the key without asking each time
    '-T',
    '/usr/bin/codesign',
  ]);
  if (!identities(keychain ?? undefined).some(item => item.name === LOCAL_IDENTITY)) {
    throw new Error('The certificate was imported but the Keychain does not list it.');
  }
  if (keychain) {
    console.log(`Made "${LOCAL_IDENTITY}" in ${keychain}, not trusted for code signing (a test keychain).`);
  } else {
    trust(cert);
    console.log(`Made "${LOCAL_IDENTITY}". pnpm package:mac signs Ava.app with it from now on.`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
