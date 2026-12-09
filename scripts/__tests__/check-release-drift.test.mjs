// node --test "scripts/__tests__/*.test.mjs"
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drift, newestRelease } from '../check-release-drift.mjs';

const changelog = `# Changelog

## Next release

- Something not out yet.

## 24–28 November 2026 · release 0.2.7

## 23–24 November 2026 · release 0.2.6
`;
const notes = date => `export const RELEASE = {\n  released: '${date}',\n  notes: [],\n};`;

test('reads the newest release and its last day', () => {
  assert.deepEqual(newestRelease(changelog), {
    version: '0.2.7',
    released: '2026-11-28',
    heading: '24–28 November 2026 · release 0.2.7',
  });
});

test('a release across two months ends on the second', () => {
  assert.equal(newestRelease('## 30 November – 2 December 2026 · release 0.3.0\n').released, '2026-12-02');
});

test('agreeing facts pass', () => {
  assert.deepEqual(drift({ changelog, packageVersion: '0.2.7', notes: notes('2026-11-28') }), []);
});

test('a version bump the changelog does not have fails', () => {
  const [problem] = drift({ changelog, packageVersion: '0.2.8', notes: notes('2026-11-28') });
  assert.match(problem, /package\.json says 0\.2\.8/);
});

test('stale release notes fail', () => {
  const [problem] = drift({ changelog, packageVersion: '0.2.7', notes: notes('2026-10-25') });
  assert.match(problem, /released 2026-10-25, but 0\.2\.7 came out 2026-11-28/);
});

test('no release heading fails', () => {
  assert.equal(drift({ changelog: '# Changelog\n', packageVersion: '0.2.7', notes: notes('2026-11-28') }).length, 1);
});
