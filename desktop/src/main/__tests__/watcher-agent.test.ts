import { describe, expect, it } from 'vitest';
import { watcherPlist, WatcherAgent } from '../watcher-agent';

// A launchctl and a folder in memory
const fakeMac = () => {
  const files = new Map<string, string>();
  const runs: string[] = [];
  let loaded = false;
  const agent = new WatcherAgent({
    home: '/Users/him',
    uid: 501,
    executable: '/Applications/Ava.app/Contents/MacOS/Ava',
    exec: async (_command, args) => {
      runs.push(args.join(' '));
      if (args[0] === 'print') return { code: loaded ? 0 : 113, stdout: '' };
      if (args[0] === 'bootstrap') loaded = true;
      if (args[0] === 'bootout') loaded = false;
      return { code: 0, stdout: '' };
    },
    readFile: async path => files.get(path) ?? null,
    writeFile: async (path, text) => void files.set(path, text),
    remove: async path => void files.delete(path),
    sleep: async () => undefined,
  });
  return { agent, files, runs };
};

describe('the watcher as a plain LaunchAgent', () => {
  it('names Ava.app by path, so every build installed there has the same plist', () => {
    const plist = watcherPlist('/Applications/Ava.app/Contents/MacOS/Ava');
    expect(plist).toBe(watcherPlist('/Applications/Ava.app/Contents/MacOS/Ava'));
    expect(plist).toContain('<string>/Applications/Ava.app/Contents/MacOS/Ava</string>');
    expect(plist).toContain('ELECTRON_RUN_AS_NODE');
    // No BundleProgram: that is the SMAppService form, which macOS pins to one build
    expect(plist).not.toContain('BundleProgram');
  });

  it('is written and loaded once; an update (the same plist) loads nothing again', async () => {
    const { agent, files, runs } = fakeMac();
    await agent.enable();
    expect(files.get('/Users/him/Library/LaunchAgents/com.nexprove.ava.watcher.plist')).toContain(
      'com.nexprove.ava.watcher',
    );
    expect(runs).toEqual([
      'print gui/501/com.nexprove.ava.watcher',
      'bootstrap gui/501 /Users/him/Library/LaunchAgents/com.nexprove.ava.watcher.plist',
    ]);
    runs.length = 0;
    await agent.enable();
    expect(runs).toEqual(['print gui/501/com.nexprove.ava.watcher']);
    expect(await agent.status()).toBe('enabled');
  });

  it('replaces a loaded job whose plist changed, after it is gone', async () => {
    const { agent, files, runs } = fakeMac();
    await agent.enable();
    files.set('/Users/him/Library/LaunchAgents/com.nexprove.ava.watcher.plist', 'an older plist');
    runs.length = 0;
    await agent.enable();
    expect(runs.filter(run => !run.startsWith('print'))).toEqual([
      'bootout gui/501/com.nexprove.ava.watcher',
      'bootstrap gui/501 /Users/him/Library/LaunchAgents/com.nexprove.ava.watcher.plist',
    ]);
    expect(await agent.status()).toBe('enabled');
  });

  it('turns off and is gone', async () => {
    const { agent, files } = fakeMac();
    await agent.enable();
    await agent.disable();
    expect(files.size).toBe(0);
    expect(await agent.status()).toBe('not-registered');
  });
});
