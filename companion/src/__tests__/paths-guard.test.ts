import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkPath, inOwnRepository, protectedWhy } from '../security/paths';

/** A made-up home folder with Ava's own checkout, another project, and the places that hold logins. */
function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ava-paths-')));
  const dataDir = join(home, 'Library', 'Application Support', 'Avi Brain');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, 'desktop-token'), 'x');
  // Ava's own source, as any checkout of her repository
  const own = join(home, 'code', 'ava');
  mkdirSync(join(own, '.git'), { recursive: true });
  writeFileSync(join(own, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/someone/ava-copilot.git\n');
  mkdirSync(join(own, 'companion', 'src'), { recursive: true });
  writeFileSync(join(own, 'companion', 'src', 'gate.ts'), '');
  // A worktree of it: a .git file pointing at the main repository
  const worktree = join(home, 'code', 'ava-wt');
  mkdirSync(join(own, '.git', 'worktrees', 'wt'), { recursive: true });
  writeFileSync(join(own, '.git', 'worktrees', 'wt', 'commondir'), '../..\n');
  mkdirSync(worktree, { recursive: true });
  writeFileSync(join(worktree, '.git'), `gitdir: ${join(own, '.git', 'worktrees', 'wt')}\n`);
  // Another project of his, and his notes
  const project = join(home, 'code', 'shop');
  mkdirSync(join(project, '.git'), { recursive: true });
  writeFileSync(join(project, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/someone/shop.git\n');
  writeFileSync(join(project, '.env'), 'KEY=1');
  writeFileSync(join(project, 'README.md'), 'hi');
  const notes = join(home, 'Notes');
  mkdirSync(notes, { recursive: true });
  mkdirSync(join(home, '.ssh'), { recursive: true });
  mkdirSync(join(home, 'Library', 'Keychains'), { recursive: true });
  return { home, dataDir, own, worktree, project, notes };
}

describe('Where Ava may read and write files', () => {
  it('denies her own code, any checkout or worktree of it, for reading and writing', () => {
    const f = fixture();
    const options = { home: f.home, dataDir: f.dataDir };
    expect(inOwnRepository(join(f.own, 'companion', 'src', 'gate.ts'))).toBe(true);
    expect(inOwnRepository(join(f.worktree, 'x.ts'))).toBe(true);
    expect(inOwnRepository(join(f.project, 'README.md'))).toBe(false);
    for (const op of ['read', 'write'] as const) {
      expect(checkPath(join(f.own, 'companion', 'src', 'gate.ts'), op, options)).toMatchObject({
        ok: false,
        reason: 'protected',
        why: 'Ava’s own code',
      });
      expect(checkPath(join(f.worktree, 'new-file.ts'), op, options).ok).toBe(false);
    }
  });

  it('denies Ava Brain’s folder, .git, .env, keys and the Mac’s login stores', () => {
    const f = fixture();
    const options = { home: f.home, dataDir: f.dataDir };
    expect(protectedWhy(join(f.dataDir, 'desktop-token'), options)).toBe('Ava Brain’s own folder');
    expect(protectedWhy(join(f.project, '.git', 'config'), options)).toMatch(/code history/);
    expect(protectedWhy(join(f.project, '.env'), options)).toMatch(/secrets/);
    expect(protectedWhy(join(f.project, '.env.local'), options)).toMatch(/secrets/);
    expect(protectedWhy(join(f.home, '.ssh', 'id_ed25519'), options)).not.toBeNull();
    expect(protectedWhy(join(f.home, 'Library', 'Keychains', 'login.keychain-db'), options)).not.toBeNull();
    expect(protectedWhy('/Applications/Ava.app/Contents/Resources/app.asar', options)).toBe('Ava’s app');
    expect(protectedWhy(join(f.project, 'README.md'), options)).toBeNull();
    expect(protectedWhy(join(f.notes, 'today.md'), options)).toBeNull();
  });

  it('keeps a path inside its root, through .. and links', () => {
    const f = fixture();
    const options = { home: f.home, dataDir: f.dataDir, root: f.notes };
    expect(checkPath('today.md', 'write', options)).toMatchObject({ ok: true, path: join(f.notes, 'today.md') });
    expect(checkPath('../code/shop/README.md', 'read', options)).toMatchObject({
      ok: false,
      why: 'outside the allowed folder',
    });
    expect(checkPath('/etc/passwd', 'read', options).ok).toBe(false);
    // A link inside the notes that points at Ava's own code
    symlinkSync(join(f.own, 'companion'), join(f.notes, 'innocent'));
    expect(checkPath('innocent/src/gate.ts', 'write', options).ok).toBe(false);
    // A link to a token file in Ava Brain's folder, with no root
    symlinkSync(join(f.dataDir, 'desktop-token'), join(f.notes, 'token.txt'));
    expect(checkPath(join(f.notes, 'token.txt'), 'read', { home: f.home, dataDir: f.dataDir }).ok).toBe(false);
  });

  it('lets his own click allow one protected request, never a way out of the root', () => {
    const f = fixture();
    expect(
      checkPath(join(f.own, 'companion', 'src', 'gate.ts'), 'read', { home: f.home, dataDir: f.dataDir, granted: true })
        .ok,
    ).toBe(true);
    expect(
      checkPath('../code/ava/README.md', 'read', { home: f.home, dataDir: f.dataDir, root: f.notes, granted: true }).ok,
    ).toBe(false);
  });

  it('refuses what is not a path', () => {
    const f = fixture();
    expect(checkPath('a\0b', 'read', { home: f.home, dataDir: f.dataDir }).ok).toBe(false);
    expect(checkPath('', 'read', { home: f.home, dataDir: f.dataDir }).ok).toBe(false);
  });
});

describe('Path checks the review asked for', () => {
  it('is not fooled by letter case, names starting with .., or a repo that only starts like Ava’s', () => {
    const f = fixture();
    const options = { home: f.home, dataDir: f.dataDir };
    expect(protectedWhy(join(f.home, 'library', 'keychains', 'login.keychain-db'), options)).not.toBeNull();
    expect(protectedWhy(join(f.project, '.GIT', 'config'), options)).not.toBeNull();
    expect(protectedWhy(join(f.dataDir, '..auth'), options)).toBe('Ava Brain’s own folder');
    const docs = join(f.home, 'code', 'docs');
    mkdirSync(join(docs, '.git'), { recursive: true });
    writeFileSync(
      join(docs, '.git', 'config'),
      '[remote "origin"]\n\turl = https://github.com/someone/ava-copilot-docs.git\n',
    );
    expect(inOwnRepository(join(docs, 'a.md'))).toBe(false);
    expect(inOwnRepository(join(f.own, 'a.md'))).toBe(true);
  });
});
