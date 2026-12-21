import { randomBytes } from 'node:crypto';
import { redactSecrets } from '../security/secrets';

/**
 * Keeps a big tool result out of the conversation (#325). Every later model call in a turn sends a tool result
 * again, so a long diff or a big MCP answer costs its tokens over and over. Over `maxBytes` (eve's
 * `offloadContent` default, 20,000) the whole result is saved as a file in the profile's workspace and the model
 * gets its path, size, the first lines and how to read the rest.
 *
 * eve's own `offloadContent` writes into eve's sandbox, and this agent has none (its workspace is Ava Brain's, and
 * `read_file` reads only there), so the same idea is done here. Only the three tools that can return a lot.
 */
export const OFFLOAD_MAX_BYTES = 20_000;
export const OFFLOADED_TOOLS = ['gh', 'mcp_read', 'mcp_call'] as const;
export const OFFLOAD_DIR = '.tool-results';
// read_file reads files up to 1 MB (MAX_READ_BYTES), so a bigger result could not be read back: it is cut instead
const MAX_SAVED_BYTES = 1_000_000;
// Saved results kept per profile; older ones are deleted
export const KEEP_RESULTS = 50;
const PREVIEW_LINES = 20;
const PREVIEW_CHARS = 2_000;

interface Saver {
  writeFile(profileId: string, path: string, content: string): Promise<{ bytes: number }>;
  pruneOldest?(profileId: string, dir: string, keep: number): Promise<void>;
}

export interface Offloaded {
  offloaded: true;
  path?: string;
  bytes: number;
  lines: number;
  preview: string;
  note: string;
}

const preview = (text: string) => text.split('\n').slice(0, PREVIEW_LINES).join('\n').slice(0, PREVIEW_CHARS);

export async function offloadLarge(
  sandbox: Saver,
  profileId: string,
  tool: string,
  callId: string | undefined,
  output: unknown,
  { maxBytes = OFFLOAD_MAX_BYTES, canRead = true }: { maxBytes?: number; canRead?: boolean } = {},
): Promise<unknown> {
  const raw = typeof output === 'string' ? output : JSON.stringify(output, null, 1);
  if (raw === undefined) return output;
  const bytes0 = Buffer.byteLength(raw, 'utf8');
  if (bytes0 <= maxBytes) return output;
  // What is saved and shown has secrets masked, so a file left in the workspace never keeps one
  const text = redactSecrets(raw).text;
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes <= maxBytes) return output;
  const lines = text.split('\n').length;
  const head = preview(text);
  const cut = (why: string): Offloaded => ({
    offloaded: true,
    bytes,
    lines,
    preview: head,
    note: `The result is ${bytes} bytes (${lines} lines) and ${why}. Only the first lines are shown; ask for less (a narrower query, a --limit, --json with fields).`,
  });
  if (bytes > MAX_SAVED_BYTES) return cut('is too large to save');
  if (!canRead) return cut('could not be saved for you to read in parts (this agent has no read_file)');
  const id = (callId ?? randomBytes(6).toString('hex')).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'call';
  const path = `${OFFLOAD_DIR}/${tool}-${id}.${typeof output === 'string' ? 'txt' : 'json'}`;
  try {
    await sandbox.writeFile(profileId, path, text);
    await sandbox.pruneOldest?.(profileId, OFFLOAD_DIR, KEEP_RESULTS).catch(() => undefined);
  } catch {
    return cut('could not be saved');
  }
  return {
    offloaded: true,
    path,
    bytes,
    lines,
    preview: head,
    note: `The result is ${bytes} bytes (${lines} lines), too big to put here, so it was saved as ${path} in your workspace. Read parts of it with read_file ({"path":"${path}","from":1,"count":200}); read only what you need.`,
  };
}
