import { describe, expect, it, vi } from 'vitest';
import { macLocale, MacListener } from '../listen';
import type { Run } from '../listen';

const helper = (replies: Record<string, string>) =>
  vi.fn<Run>(async (_file, args) => {
    const reply = replies[args.join(' ')];
    if (reply === undefined) throw new Error('not run');
    return reply;
  });

describe('the Mac’s own speech recognition', () => {
  it('names his language as macOS does', () => {
    expect(macLocale('en-NG')).toBe('en-NG');
    expect(macLocale('pt_br')).toBe('pt-BR');
    expect(macLocale('fr')).toBe('fr');
    expect(macLocale('../x')).toBe('en-US');
  });

  it('listens only when macOS has the language, and asks once in a while, not every time', async () => {
    let now = 0;
    const exec = helper({
      'check en-NG': '{"supported":true,"installed":true}\n',
      'check fr-FR': '{"supported":true,"installed":false}\n',
      'check yo-NG': '{"supported":false,"installed":false}\n',
    });
    const mac = new MacListener('/app/bin/ava-listen', exec, () => now);
    expect(await mac.canListen('en-NG')).toBe(true);
    expect(await mac.canListen('en-NG')).toBe(true);
    expect(exec).toHaveBeenCalledTimes(1);
    // A language macOS has not downloaded is never downloaded by Ava: the app's own model listens
    expect(await mac.canListen('fr-FR')).toBe(false);
    expect(await mac.canListen('yo-NG')).toBe(false);
    now += 11 * 60_000;
    await mac.canListen('en-NG');
    expect(exec).toHaveBeenCalledTimes(4);
  });

  it('is never ready without the helper, or when the helper breaks', async () => {
    expect(await new MacListener(null).canListen('en-US')).toBe(false);
    const broken = new MacListener(
      '/x',
      vi.fn<Run>(async () => 'not json'),
    );
    expect(await broken.canListen('en-US')).toBe(false);
    const fails = vi.fn<Run>(async () => Promise.reject(new Error('ENOENT')));
    const missing = new MacListener('/x', fails);
    expect(await missing.canListen('en-US')).toBe(false);
    // A helper that failed to answer is asked again next time, not written off for ten minutes
    expect(await missing.canListen('en-US')).toBe(false);
    expect(fails).toHaveBeenCalledTimes(2);
  });

  it('sends the samples on stdin and reads the words back', async () => {
    const exec = vi.fn<Run>(async () => '{"text":"Remind me to call at nine."}\n');
    const mac = new MacListener('/app/bin/ava-listen', exec);
    const samples = new Float32Array([0.1, -0.2, 0.3]);
    expect(await mac.transcribe(samples, 'en-US')).toBe('Remind me to call at nine.');
    const [file, args, input] = exec.mock.calls[0];
    expect(file).toBe('/app/bin/ava-listen');
    expect(args).toEqual(['transcribe', 'en-US']);
    expect(new Float32Array(new Uint8Array(input!).buffer)).toEqual(samples);
  });

  it('says why it could not, and asks macOS again next time', async () => {
    const exec = helper({
      'check en-US': '{"supported":true,"installed":true}',
      'transcribe en-US': '{"error":"The Mac could not write that down."}',
    });
    const mac = new MacListener('/x', exec);
    expect(await mac.canListen('en-US')).toBe(true);
    await expect(mac.transcribe(new Float32Array(4), 'en-US')).rejects.toThrow('could not write');
    await mac.canListen('en-US');
    expect(exec.mock.calls.filter(([, args]) => args[0] === 'check')).toHaveLength(2);
  });
});
