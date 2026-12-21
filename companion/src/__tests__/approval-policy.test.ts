import { describe, expect, it } from 'vitest';
import { askUnlessKnownSafe, SAFE_TOOLS } from '../../agent/lib/approval-policy';

// The policy only reads the tool's name
const decide = (toolName: string) => askUnlessKnownSafe({ toolName } as never);

describe('agent-level approval (#326)', () => {
  it('lets the known sandbox-only and read tools leave the decision to the tool', () => {
    for (const name of ['run_command', 'read_file', 'write_file', 'gh', 'mcp_read', 'publish_artifact']) {
      expect(decide(name)).toBeUndefined();
    }
  });

  it('asks first for the tools that post or change things, even if their own gate were forgotten', () => {
    expect(decide('gh_write')).toBe('user-approval');
    expect(decide('mcp_call')).toBe('user-approval');
  });

  it('asks first for a new or unlisted tool', () => {
    expect(decide('send_email')).toBe('user-approval');
    expect(decide('brand_new_tool')).toBe('user-approval');
    expect(decide('')).toBe('user-approval');
  });

  it('matches names exactly, so a lookalike does not slip through', () => {
    expect(decide('read_file2')).toBe('user-approval');
    expect(decide('Gh')).toBe('user-approval');
    expect(decide('gh ')).toBe('user-approval');
  });

  it('keeps the safe list to the tools the profile can hand out, none of which post', () => {
    expect([...SAFE_TOOLS].sort()).toEqual([
      'gh',
      'mcp_read',
      'publish_artifact',
      'read_file',
      'run_command',
      'write_file',
    ]);
  });
});
