import { describe, expect, it, vi } from 'vitest';
import { runSpokenCommand } from '../voice/commands';

const speaking = { speaking: true, held: false };
const held = { speaking: false, held: true };
const silent = { speaking: false, held: false };
const controls = () => ({ stop: vi.fn(), pause: vi.fn(() => true), carryOn: vi.fn(), skip: vi.fn(), setMode: vi.fn() });

describe('spoken commands in the app (#46)', () => {
  it('does what was meant, however it was put', () => {
    const c = controls();
    expect(runSpokenCommand('give me a sec', c, speaking)).toBe('stop');
    expect(runSpokenCommand("let's get back to that", c, held)).toBe('resume');
    expect(runSpokenCommand('Ava, quiet mode', c, silent)).toBe('quiet');
    expect(runSpokenCommand('skip that', c, speaking)).toBe('skip');
    expect(runSpokenCommand('pause', c, speaking)).toBe('pause');
    expect(c.stop).toHaveBeenCalledTimes(1);
    expect(c.carryOn).toHaveBeenCalledTimes(1);
    expect(c.setMode).toHaveBeenCalledWith('quiet');
    expect(c.skip).toHaveBeenCalledTimes(1);
    expect(c.pause).toHaveBeenCalledTimes(1);
  });

  it('treats words said while she is silent as an answer to her, not a command', () => {
    const c = controls();
    expect(runSpokenCommand('stop', c, silent)).toBeNull();
    expect(runSpokenCommand('Ava, go ahead', c, silent)).toBeNull();
    expect(runSpokenCommand('Ava, go ahead', c, speaking)).toBeNull();
    expect(runSpokenCommand('Ava, skip', c, held)).toBeNull();
    expect(c.stop).not.toHaveBeenCalled();
  });

  it('leaves ordinary speech, snooze and guesses to the chat', () => {
    const c = controls();
    expect(runSpokenCommand('I need to stop at the shop on the way home', c, speaking)).toBeNull();
    expect(runSpokenCommand('remind me later', c, speaking)).toBeNull();
    expect(runSpokenCommand('Ava could you maybe snooze the thing', c, speaking)).toBeNull();
    expect(c.stop).not.toHaveBeenCalled();
    expect(c.setMode).not.toHaveBeenCalled();
  });
});
