import type { ApprovalPolicy } from 'eve/tools/approval';

/**
 * The agent-level safety net (#326): one approval rule for every tool call a session makes.
 *
 * eve runs this next to each tool's own `approval` and keeps the stricter result, so it can only add a gate. The
 * rule is a short list of tools known to stay inside the sandbox or only read; everything else asks first. A new
 * tool that can send or post therefore asks even when its author forgot `approval: always()`. A tool is added here
 * only when it cannot leave the sandbox, and a test names each one.
 */
export const SAFE_TOOLS: ReadonlySet<string> = new Set([
  // The sandbox shell has no network and no secrets; with network the tool carries its own always()
  'run_command',
  'read_file',
  'write_file',
  // gh runs read-only subcommands; posting is gh_write, which carries always()
  'gh',
  // mcp_read only reaches tools the profile lists as read-only; mcp_call can change things and carries always()
  'mcp_read',
  // The page is shown with no network access
  'publish_artifact',
]);

export const askUnlessKnownSafe: ApprovalPolicy = ctx => (SAFE_TOOLS.has(ctx.toolName) ? undefined : 'user-approval');
