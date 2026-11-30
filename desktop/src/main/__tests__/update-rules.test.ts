import { describe, expect, it } from 'vitest';
import {
  bundleOf,
  compareVersions,
  isDownloadUrl,
  manifestProblem,
  manifestSchema,
  pickUpdate,
  sameSigner,
} from '../update-rules';

const asset = (name: string) => ({
  name,
  size: 10,
  browser_download_url: `https://github.com/AviOfLagos/ava-copilot/releases/download/x/${name}`,
});
const release = (tag: string, extra: Partial<{ draft: boolean; prerelease: boolean; assets: unknown[] }> = {}) => {
  const version = tag.replace('ava-app-v', '');
  return {
    tag_name: tag,
    draft: false,
    prerelease: false,
    body: `Notes for ${version}`,
    assets: [asset('latest-mac.json'), asset(`Ava-${version}-mac-arm64.zip`)],
    ...extra,
  };
};

describe('Ava.app updates', () => {
  it('compares versions number by number', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('0.1.0', '0.2.0')).toBeLessThan(0);
    expect(compareVersions('1.0', '1.0.0')).toBeNull();
  });

  it('offers the newest published app release for this Mac, newer than the one running', () => {
    const releases = [
      release('v0.2.7'), // the extension's
      release('ava-app-v0.3.0', { draft: true }),
      release('ava-app-v0.2.5', { prerelease: true }),
      release('ava-app-v0.1.0'),
      release('ava-app-v0.2.0'),
      release('ava-app-v0.1.5'),
    ];
    expect(pickUpdate(releases, '0.1.0', 'arm64')).toMatchObject({
      version: '0.2.0',
      zipName: 'Ava-0.2.0-mac-arm64.zip',
      notes: 'Notes for 0.2.0',
    });
    expect(pickUpdate(releases, '0.2.0', 'arm64')).toBeNull();
    // No build for an Intel Mac
    expect(pickUpdate(releases, '0.1.0', 'x64')).toBeNull();
    expect(pickUpdate('not a list', '0.1.0', 'arm64')).toBeNull();
  });

  it('takes files only from GitHub, over https', () => {
    expect(isDownloadUrl('https://github.com/AviOfLagos/ava-copilot/releases/download/a/b.zip')).toBe(true);
    expect(isDownloadUrl('http://github.com/a.zip')).toBe(false);
    expect(isDownloadUrl('https://example.com/a.zip')).toBe(false);
    const elsewhere = release('ava-app-v0.2.0');
    elsewhere.assets[1] = { ...asset('Ava-0.2.0-mac-arm64.zip'), browser_download_url: 'https://evil.test/a.zip' };
    expect(pickUpdate([elsewhere], '0.1.0', 'arm64')).toBeNull();
  });

  it('checks the manifest against the release it came with', () => {
    const offer = pickUpdate([release('ava-app-v0.2.0')], '0.1.0', 'arm64')!;
    const manifest = manifestSchema.parse({
      version: '0.2.0',
      arch: 'arm64',
      file: 'Ava-0.2.0-mac-arm64.zip',
      sha256: 'a'.repeat(64),
      size: 10,
      signer: 'B'.repeat(64),
    });
    expect(manifestProblem(manifest, offer, 'arm64')).toBeNull();
    expect(manifestProblem({ ...manifest, version: '0.3.0' }, offer, 'arm64')).toMatch(/another version/);
    expect(manifestProblem({ ...manifest, arch: 'x64' }, offer, 'arm64')).toMatch(/this Mac/);
    expect(manifestSchema.safeParse({ ...manifest, file: '../evil.zip' }).success).toBe(false);
  });

  it('takes an update only from the same certificate, or the same Apple team for a Developer ID', () => {
    const local = { leaf: 'A'.repeat(64), team: null };
    expect(sameSigner(local, { leaf: 'A'.repeat(64), team: null })).toBe(true);
    expect(sameSigner(local, { leaf: 'B'.repeat(64), team: null })).toBe(false);
    const developer = { leaf: 'C'.repeat(64), team: 'ABCDE12345' };
    expect(sameSigner(developer, { leaf: 'D'.repeat(64), team: 'ABCDE12345' })).toBe(true);
    expect(sameSigner(developer, { leaf: 'D'.repeat(64), team: 'ZZZZZ99999' })).toBe(false);
    expect(sameSigner(local, { leaf: 'D'.repeat(64), team: 'ABCDE12345' })).toBe(false);
  });

  it('refuses a manifest whose download is far too large to be Ava', () => {
    const base = { version: '0.2.0', arch: 'arm64', file: 'Ava-0.2.0-mac-arm64.zip', sha256: 'a'.repeat(64) };
    expect(manifestSchema.safeParse({ ...base, size: 10 ** 12, signer: 'B'.repeat(64) }).success).toBe(false);
  });

  it('finds the app bundle a running file is in', () => {
    expect(bundleOf('/Applications/Ava.app/Contents/Resources/app')).toBe('/Applications/Ava.app');
    expect(bundleOf('/Users/me/ava/desktop')).toBeNull();
  });
});
