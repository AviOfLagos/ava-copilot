import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { prepareEveProject } from '../sessions/eve';
import { tempDir } from './helpers';

describe('prepareEveProject', () => {
  let dir: ReturnType<typeof tempDir> | null = null;
  afterEach(() => dir?.remove());

  it('gives eve a folder of its own made from the read-only package, and mends stale links', async () => {
    dir = tempDir();
    const root = dir.path;
    const pkg = join(root, 'Ava.app', 'brain');
    for (const dir of ['agent', '.output', 'node_modules']) mkdirSync(join(pkg, dir), { recursive: true });
    writeFileSync(join(pkg, 'package.json'), '{}');
    const work = join(root, 'data', 'eve');
    mkdirSync(work, { recursive: true });
    // An older install's link
    symlinkSync(join(root, 'old', 'node_modules'), join(work, 'node_modules'));
    writeFileSync(join(pkg, 'agent', 'agent.ts'), 'v2');

    prepareEveProject(pkg, work);
    // eve does not follow links for these: real copies, fresh at each start
    for (const part of ['agent', '.output', 'package.json'])
      expect(lstatSync(join(work, part)).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(work, 'agent', 'agent.ts'), 'utf8')).toBe('v2');
    expect(readlinkSync(join(work, 'node_modules'))).toBe(join(pkg, 'node_modules'));
    // Run again: nothing changes, and eve's own store beside the links is left alone
    mkdirSync(join(work, '.eve'));
    prepareEveProject(pkg, work);
    expect(existsSync(join(work, '.eve'))).toBe(true);
  });
});
