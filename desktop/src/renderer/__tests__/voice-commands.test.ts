import { describe, expect, it, vi } from 'vitest';
import { runSpokenCommand } from '../voice/commands';

const controls = () => ({ stop: vi.fn(), pause: vi.fn(() => true), carryOn: vi.fn(), skip: vi.fn(), setMode: vi.fn() });

describe('spoken commands in the app (#46)', () => {
  it('does what was meant, however it was put', () => {
    const c = controls();
    expect(runSpokenCommand('give me a sec', c)).toBe('stop');
    expect(runSpokenCommand("let's get back to that", c)).toBe('resume');
    expect(runSpokenCommand('Ava, quiet mode', c)).toBe('quiet');
    expect(runSpokenCommand('skip that', c)).toBe('skip');
    expect(runSpokenCommand('pause', c)).toBe('pause');
    expect(c.stop).toHaveBeenCalledTimes(1);
    expect(c.carryOn).toHaveBeenCalledTimes(1);
    expect(c.setMode).toHaveBeenCalledWith('quiet');
    expect(c.skip).toHaveBeenCalledTimes(1);
    expect(c.pause).toHaveBeenCalledTimes(1);
  });

  it('leaves ordinary speech, snooze and guesses to the chat', () => {
    const c = controls();
    expect(runSpokenCommand('I need to stop at the shop on the way home', c)).toBeNull();
    expect(runSpokenCommand('remind me later', c)).toBeNull();
    expect(runSpokenCommand('Ava could you maybe snooze the thing', c)).toBeNull();
    expect(c.stop).not.toHaveBeenCalled();
    expect(c.setMode).not.toHaveBeenCalled();
  });
});
