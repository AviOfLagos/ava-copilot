import { CLAUDE_CODE_CHAT_PREFIX, CLAUDE_CODE_INSTALL_LINE, CLAUDE_CODE_SIGN_IN_LINE } from '@protocol';
import type { ClaudeCodeModelName, ClaudeCodeStatus } from '@protocol';

/**
 * The words of "Your Claude Code plan" in Settings › Models and in a chat's model menu (docs/claude-code-model.md).
 * Plain code, tested in models-claude-code.test.ts.
 */

export const CLAUDE_CODE_NAME = 'Claude (your Claude Code plan)';

const MODEL_WORDS: Record<ClaudeCodeModelName, string> = { sonnet: 'Sonnet', opus: 'Opus' };

export const claudeCodeModelWord = (model: ClaudeCodeModelName) => MODEL_WORDS[model];

export const CLAUDE_CODE_PERSONAL =
  'For your own use on this Mac only. Ava runs the Claude Code app you signed in to and reads its answer; she never sees or keeps your Claude sign-in. Not something to give to other people.';

export const CLAUDE_CODE_WORDS_ONLY =
  'Claude Code’s own tools stay off, and Ava’s tools (browser, WhatsApp, files, memory) are not used either: in these chats Ava answers in words only. Agents and helpers keep using the model above.';

/** What Settings says about the `claude` CLI on this Mac. */
export function claudeCodeLine(status: ClaudeCodeStatus): string {
  const version = status.version ? `Claude Code ${status.version}` : 'Claude Code';
  switch (status.state) {
    case 'ready':
      return `Found and signed in (${version}${status.plan ? `, ${planWord(status.plan)} plan` : ''}).`;
    case 'signed-out':
      return `Found (${version}), but not signed in.`;
    case 'not-plan':
      return `Found (${version}), but signed in with an API key, not your plan.`;
    default:
      return 'Not installed on this Mac.';
  }
}

const planWord = (plan: string) => plan.charAt(0).toUpperCase() + plan.slice(1).replace(/_/g, ' ');

/** The one thing he must do in Terminal before it can be used, if any: what to say and the exact line. */
export function claudeCodeFix(status: ClaudeCodeStatus): { say: string; line: string } | null {
  if (status.state === 'not-installed')
    return {
      say: 'To install it, open Terminal, paste this line and press Return. Then sign in with the line Ava shows next.',
      line: CLAUDE_CODE_INSTALL_LINE,
    };
  if (status.state === 'signed-out' || status.state === 'not-plan')
    return {
      say: 'To sign in with your plan, open Terminal, paste this line, press Return and follow the browser.',
      line: CLAUDE_CODE_SIGN_IN_LINE,
    };
  return null;
}

/** While the plan is at its usage limit: who answers instead, and until when. */
export function claudeCodeLimitLine(status: ClaudeCodeStatus, now: number): string | null {
  if (!status.limitUntil || status.limitUntil <= now) return null;
  const when = new Date(status.limitUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return status.fallback
    ? `Your plan reached its usage limit. ${status.fallback} answers until about ${when}.`
    : `Your plan reached its usage limit until about ${when}. Set a model above to keep going meanwhile.`;
}

/** The chat menu's entries for his plan, shown only when it is found and signed in. */
export function claudeCodeChoices(status: ClaudeCodeStatus | undefined): { id: string; label: string }[] {
  if (status?.state !== 'ready') return [];
  return (['sonnet', 'opus'] as const).map(model => ({
    id: `${CLAUDE_CODE_CHAT_PREFIX}${model}`,
    label: `${CLAUDE_CODE_NAME} · ${MODEL_WORDS[model]}`,
  }));
}

/** A chat's own model's name when it is his plan (`claude-code:opus`), else null. */
export function claudeCodeLabel(id: string): string | null {
  const model = id.startsWith(CLAUDE_CODE_CHAT_PREFIX) ? id.slice(CLAUDE_CODE_CHAT_PREFIX.length) : '';
  return model === 'sonnet' || model === 'opus' ? `${CLAUDE_CODE_NAME} · ${MODEL_WORDS[model]}` : null;
}

/** What a chat that chose nothing answers with, as its menu's first entry says. */
export function defaultModelLabel(setModel: string | null, status: ClaudeCodeStatus | undefined): string | null {
  if (status?.on) return `${CLAUDE_CODE_NAME} · ${MODEL_WORDS[status.model]}`;
  return setModel;
}
