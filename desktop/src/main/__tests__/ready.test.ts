import { describe, expect, it } from 'vitest';
import { avaFolders, makeFolders, seenReady } from '../ready';

// Paths only: no folder of his is made
describe('Ava’s folders', () => {
  it('are made for him, private where they hold his data, and follow AVI_BRAIN_HOME', async () => {
    const folders = avaFolders('/Users/test');
    expect(folders.map(item => [item.id, item.path, item.private])).toEqual([
      ['data', '/Users/test/Library/Application Support/Avi Brain', true],
      ['files', '/Users/test/Documents/Ava', false],
      ['recordings', '/Users/test/Movies/Ava recordings', false],
      ['logs', '/Users/test/Library/Logs/Avi Brain', true],
    ]);
    expect(avaFolders('/Users/test', { AVI_BRAIN_HOME: '/elsewhere' })[0].path).toBe('/elsewhere');

    const made = new Map<string, number>();
    const result = await makeFolders(
      folders,
      async (path, mode) => {
        // He said no to Documents: that one is shown as not made, and the rest still are
        if (path.includes('Documents')) throw new Error('EPERM');
        made.set(path, mode);
      },
      async path => made.has(path),
    );
    expect(result.map(item => [item.id, item.made])).toEqual([
      ['data', true],
      ['files', false],
      ['recordings', true],
      ['logs', true],
    ]);
    expect(made.get('/Users/test/Library/Application Support/Avi Brain')).toBe(0o700);
  });

  it('reads whether he is past the screen, and counts a broken record as not', () => {
    expect(seenReady(null)).toBe(false);
    expect(seenReady('{')).toBe(false);
    expect(seenReady('{"seen":"yes"}')).toBe(false);
    expect(seenReady('{"seen":true,"at":1}')).toBe(true);
  });
});
