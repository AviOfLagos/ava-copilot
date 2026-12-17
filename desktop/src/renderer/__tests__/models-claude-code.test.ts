import { describe, expect, it } from 'vitest';
import type { ClaudeCodeStatus } from '@protocol';
import { isViewPath } from '../../main/brain';
import { DESKTOP_CLAUDE_CODE_ROUTES } from '@protocol';
import {
  claudeCodeChoices,
  claudeCodeFix,
  claudeCodeLabel,
  claudeCodeLimitLine,
  claudeCodeLine,
  defaultModelLabel,
} from '../views/models/claude-code-text';

const status = (over: Partial<ClaudeCodeStatus> = {}): ClaudeCodeStatus => ({
  state: 'ready',
  version: '2.1.0',
  plan: 'max',
  on: false,
  model: 'sonnet',
  limitUntil: null,
  fallback: null,
  ...over,
});

describe('Your Claude Code plan in Settings › Models', () => {
  it('says whether Claude Code is found and signed in, and gives the one Terminal line when it is not', () => {
    expect(claudeCodeLine(status())).toBe('Found and signed in (Claude Code 2.1.0, Max plan).');
    expect(claudeCodeFix(status())).toBeNull();

    expect(claudeCodeLine(status({ state: 'not-installed', version: null }))).toBe('Not installed on this Mac.');
    expect(claudeCodeFix(status({ state: 'not-installed' }))?.line).toBe(
      'curl -fsSL https://claude.ai/install.sh | bash',
    );

    expect(claudeCodeLine(status({ state: 'signed-out' }))).toMatch(/not signed in/);
    expect(claudeCodeFix(status({ state: 'signed-out' }))?.line).toBe('claude auth login');
    expect(claudeCodeFix(status({ state: 'not-plan' }))?.line).toBe('claude auth login');
  });

  it('says who answers while the plan is at its limit', () => {
    const now = Date.UTC(2026, 11, 17, 10);
    expect(claudeCodeLimitLine(status({ limitUntil: now - 1 }), now)).toBeNull();
    expect(claudeCodeLimitLine(status({ limitUntil: now + 60_000, fallback: 'gemini-4-neon' }), now)).toMatch(
      /^Your plan reached its usage limit\. gemini-4-neon answers until about /,
    );
    expect(claudeCodeLimitLine(status({ limitUntil: now + 60_000 }), now)).toMatch(/Set a model above/);
  });

  it('is offered in a chat’s model menu only when found and signed in', () => {
    expect(claudeCodeChoices(undefined)).toEqual([]);
    expect(claudeCodeChoices(status({ state: 'signed-out' }))).toEqual([]);
    expect(claudeCodeChoices(status()).map(choice => choice.label)).toEqual([
      'Claude (your Claude Code plan) · Sonnet',
      'Claude (your Claude Code plan) · Opus',
    ]);
    expect(claudeCodeChoices(status()).map(choice => choice.id)).toEqual(['claude-code:sonnet', 'claude-code:opus']);
    expect(defaultModelLabel('gpt-test', status())).toBe('gpt-test');
    expect(claudeCodeLabel('claude-code:opus')).toBe('Claude (your Claude Code plan) · Opus');
    expect(claudeCodeLabel('gpt-test')).toBeNull();
    expect(defaultModelLabel('gpt-test', status({ on: true, model: 'opus' }))).toBe(
      'Claude (your Claude Code plan) · Opus',
    );
  });

  it('is read and set through the window’s view channel', () => {
    expect(isViewPath(DESKTOP_CLAUDE_CODE_ROUTES.read)).toBe(true);
    expect(isViewPath(DESKTOP_CLAUDE_CODE_ROUTES.set)).toBe(true);
  });
});
