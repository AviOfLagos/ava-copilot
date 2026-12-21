import { describe, expect, it } from 'vitest';
import { OFFLOAD_DIR, offloadLarge } from '../sessions/offload';

const memory = () => {
  const files = new Map<string, string>();
  return {
    files,
    writeFile: async (_profile: string, path: string, content: string) => {
      files.set(path, content);
      return { bytes: content.length };
    },
  };
};
const big = {
  exitCode: 0,
  stdout: Array.from({ length: 3000 }, (_, i) => `line ${i} of a long diff`).join('\n'),
  stderr: '',
};

describe('offloadLarge (#325)', () => {
  it('leaves a small result alone', async () => {
    const sandbox = memory();
    const small = { exitCode: 0, stdout: 'ok', stderr: '' };
    expect(await offloadLarge(sandbox, 'p', 'gh', 'call_1', small)).toBe(small);
    expect(sandbox.files.size).toBe(0);
  });

  it('saves a big result whole, and tells the model the path and the first lines only', async () => {
    const sandbox = memory();
    const out = (await offloadLarge(sandbox, 'p', 'gh', 'call_1', big)) as Record<string, unknown>;
    expect(out).toMatchObject({ offloaded: true, path: `${OFFLOAD_DIR}/gh-call_1.json` });
    expect(JSON.stringify(out).length).toBeLessThan(5_000);
    // Retrievable: the saved file is the full result
    const saved = JSON.parse(sandbox.files.get(`${OFFLOAD_DIR}/gh-call_1.json`)!) as typeof big;
    expect(saved).toEqual(big);
    expect(saved.stdout).toContain('line 2999 of a long diff');
  });

  it('cuts a result too big to save, and one the agent could not read back', async () => {
    const sandbox = memory();
    const huge = 'x'.repeat(1_100_000);
    expect(await offloadLarge(sandbox, 'p', 'mcp_read', 'c', huge)).toMatchObject({
      offloaded: true,
      bytes: 1_100_000,
    });
    expect(await offloadLarge(sandbox, 'p', 'mcp_read', 'c', big, { canRead: false })).not.toHaveProperty('path');
    expect(sandbox.files.size).toBe(0);
    const broken = { writeFile: async () => Promise.reject(new Error('disk')) };
    expect(await offloadLarge(broken, 'p', 'gh', 'c', big)).not.toHaveProperty('path');
  });

  it('keeps a call id from escaping the folder', async () => {
    const sandbox = memory();
    const out = (await offloadLarge(sandbox, 'p', 'gh', '../../x', big)) as { path: string };
    expect(out.path).toBe(`${OFFLOAD_DIR}/gh-x.json`);
  });
});

describe('offloadLarge safety', () => {
  it('cuts a 1-2 MB result (read_file reads 1 MB) and masks secrets in what it saves', async () => {
    const sandbox = memory();
    expect(await offloadLarge(sandbox, 'p', 'gh', 'c', 'y'.repeat(1_500_000))).not.toHaveProperty('path');
    const withKey = { stdout: `token ghp_${'a1B2c3D4e5'.repeat(4)}\n${'z\n'.repeat(15_000)}` };
    const out = (await offloadLarge(sandbox, 'p', 'gh', 'k', withKey)) as { path: string };
    expect(sandbox.files.get(out.path)).not.toContain('ghp_a1B2c3D4e5');
  });

  it('asks the workspace to prune old results after saving', async () => {
    const calls: unknown[][] = [];
    const sandbox = { ...memory(), pruneOldest: async (...args: unknown[]) => void calls.push(args) };
    await offloadLarge(sandbox, 'p', 'gh', 'c', big);
    expect(calls).toEqual([['p', OFFLOAD_DIR, 50]]);
  });
});
