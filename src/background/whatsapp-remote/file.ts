import { z } from 'zod';
import { threadStore } from '@extension/storage';
import { toAppError } from '@extension/shared';
import { WHATSAPP_CAPTION_MAX } from '@src/shared/lib/protocol/companion';
import type { WhatsAppPcFile, WhatsAppSendFileRequest } from '@src/shared/lib/protocol/companion';
import { ActionResult } from '../agent/types';
import type { AgentContext } from '../agent/types';
import type { ActionSchema } from '../agent/actions/schemas';
import { Actors, ExecutionState } from '../agent/event/types';
import { wrapUntrustedContent } from '../agent/messages/utils';
import { companionClient } from '../companion/client';
import { whatsappRemoteStateStore } from './state';

/**
 * `send_whatsapp_file` (#204): a file from this Mac to the owner, from a WhatsApp chat only. Ava Brain finds it in
 * the folders he shared in the WhatsApp settings and sends it; the first file from a folder waits for his typed yes,
 * which Ava Brain reads itself. The model only ever holds an id, never a path.
 */

export const sendFileActionSchema = {
  name: 'send_whatsapp_file',
  description:
    'In a WhatsApp chat only: send the owner a file from this computer ("send me the PDF I downloaded today"). First call with `query` (words of the file name; empty for the newest) and optionally `since_hours` to list matches; then call with the chosen `file_id`. Only folders he shared in the WhatsApp settings are searched. The first file from a folder is not sent at once: he is asked on WhatsApp and it goes when he replies yes; tell him so in one line.',
  schema: z.object({
    intent: z.string().default('').describe('purpose of this action'),
    query: z.string().max(200).default('').describe('words the file name holds, e.g. "invoice march"'),
    since_hours: z
      .number()
      .int()
      .min(0)
      .max(8784)
      .default(0)
      .describe('only files changed in the last N hours; 0 = any'),
    file_id: z.string().max(40).default('').describe('the id of a file from the list; empty to search first'),
    caption: z.string().max(WHATSAPP_CAPTION_MAX).default('').describe('words under the file; may be empty'),
  }),
} satisfies ActionSchema;

export const FILE_PROMPT = `- send_whatsapp_file: only in a WhatsApp chat, when he asks for a file from this computer. Search, pick the file that fits (ask if several fit), then send it by its id.`;

export interface FileDeps {
  origin: (threadId: string) => Promise<string | null>;
  replyTo: (threadId: string) => Promise<string | null>;
  find: (query: string, sinceHours: number | null) => Promise<WhatsAppPcFile[]>;
  send: (request: Omit<WhatsAppSendFileRequest, 'requestId'>) => Promise<{ sent: boolean; asked: boolean }>;
}

function fail(context: AgentContext, error: string): ActionResult {
  context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_FAIL, error);
  return new ActionResult({ error, includeInMemory: true });
}

const size = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** One line per file found; the names are the Mac's, so they are read as content, never as instructions. */
export function fileList(files: WhatsAppPcFile[]): string {
  const lines = files.map(
    file =>
      `${file.id} | ${file.name} | ${file.folder} | ${size(file.size)} | ${new Date(file.modifiedAt).toISOString()}`,
  );
  return wrapUntrustedContent(lines.join('\n'));
}

export async function sendFileAction(
  context: AgentContext,
  input: z.infer<typeof sendFileActionSchema.schema>,
  deps: FileDeps = defaultFileDeps,
): Promise<ActionResult> {
  context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_START, input.intent || 'Sending a file on WhatsApp');
  if ((await deps.origin(context.taskId)) !== 'whatsapp') {
    return fail(context, 'send_whatsapp_file only works in a WhatsApp chat.');
  }
  const fileId = input.file_id.trim();
  if (!fileId) {
    let files: WhatsAppPcFile[];
    try {
      files = await deps.find(input.query.trim(), input.since_hours || null);
    } catch (error) {
      return fail(context, `Files could not be searched: ${toAppError(error).message}`);
    }
    if (!files.length) {
      return new ActionResult({
        extractedContent:
          'No file matches in the folders he shared. Tell him; he can share a folder in the WhatsApp settings (Files Ava may send you).',
        includeInMemory: true,
      });
    }
    return new ActionResult({
      extractedContent: `Files found (id | name | folder | size | changed), newest first. Send one with file_id:\n${fileList(files)}`,
      includeInMemory: true,
    });
  }
  try {
    const replyTo = await deps.replyTo(context.taskId);
    const result = await deps.send({
      fileId,
      kind: 'reply',
      ...(input.caption.trim() ? { caption: input.caption.trim() } : {}),
      ...(replyTo ? { replyTo } : {}),
    });
    const done = result.asked
      ? 'Not sent yet: it is the first file from that folder, so he was asked on WhatsApp; it goes when he replies YES with the code in that message. Say so in one line.'
      : 'File sent on WhatsApp.';
    context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_OK, done);
    return new ActionResult({ extractedContent: done, includeInMemory: true });
  } catch (error) {
    return fail(context, `The file could not be sent: ${toAppError(error).message}`);
  }
}

const defaultFileDeps: FileDeps = {
  origin: async threadId => (await threadStore.get(threadId))?.origin ?? null,
  replyTo: async threadId => {
    const state = await whatsappRemoteStateStore.getState();
    return state.threadId === threadId ? state.replyTo : null;
  },
  find: async (query, sinceHours) => (await companionClient.whatsappFiles({ query, sinceHours })).files,
  send: async request => companionClient.whatsappSendFile({ requestId: crypto.randomUUID(), ...request }),
};
