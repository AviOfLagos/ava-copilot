import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Every Dexie database's `version(n)` calls, read from the source: no number twice, and each one higher than the one
 * before it. Three pull requests once all claimed v12; each passed on its own and the clash showed only after they
 * were merged together (#173).
 */

const SRC = resolve(__dirname, '../../../..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === '__tests__' || entry.name === 'node_modules' ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** The literal version numbers a file declares, in the order written. A computed version (a restore) is skipped. */
function declaredVersions(text: string): number[] {
  return [...text.matchAll(/\.version\(\s*(\d+)\s*\)/g)].map(match => Number(match[1]));
}

function versionProblems(versions: number[]): string[] {
  const problems: string[] = [];
  const seen = new Set<number>();
  versions.forEach((version, index) => {
    if (seen.has(version)) problems.push(`version(${version}) is declared twice`);
    seen.add(version);
    if (index > 0 && version <= versions[index - 1]) {
      problems.push(`version(${version}) comes after version(${versions[index - 1]})`);
    }
  });
  return problems;
}

describe('Dexie versions', () => {
  it('finds the problems it is meant to catch', () => {
    expect(declaredVersions('db.version(1).stores({}); this.version( 12 ).stores({}); old.version(x.v)')).toEqual([
      1, 12,
    ]);
    expect(versionProblems([1, 2, 3])).toEqual([]);
    expect(versionProblems([1, 12, 12])).toEqual([
      'version(12) is declared twice',
      'version(12) comes after version(12)',
    ]);
    expect(versionProblems([1, 3, 2])).toEqual(['version(2) comes after version(3)']);
  });

  it('are unique and ascending in every database in src/', () => {
    const files = sourceFiles(SRC)
      .map(path => ({ path, versions: declaredVersions(readFileSync(path, 'utf8')) }))
      .filter(file => file.versions.length > 0);
    // The databases this guards: threads, recordings, the vault
    expect(files.length).toBeGreaterThanOrEqual(3);
    const problems = files.flatMap(file =>
      versionProblems(file.versions).map(problem => `${relative(SRC, file.path)}: ${problem}`),
    );
    expect(problems).toEqual([]);
  });
});
