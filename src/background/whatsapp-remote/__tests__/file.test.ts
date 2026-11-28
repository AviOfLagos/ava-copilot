import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type { AgentContext } from '../../agent/types';
import { sendFileAction, sendFileActionSchema } from '../file';
import type { FileDeps } from '../file';

const context = { taskId: 'wa-thread', emitEvent: () => undefined } as unknown as AgentContext;
const input = (extra: Record<string, unknown> = {}) => sendFileActionSchema.schema.parse({ ...extra });
const FILE = {
  id: 'f_0123456789abcdef0123',
  name: 'Invoice March.pdf',
  folder: '~/Downloads',
  size: 2_400_000,
  modifiedAt: Date.UTC(2026, 10, 28, 9),
};

function deps(overrides: Partial<FileDeps> = {}) {
  const asked: { query: string; sinceHours: number | null }[] = [];
  const sent: Parameters<FileDeps['send']>[0][] = [];
  const all: FileDeps = {
    origin: async () => 'whatsapp',
    replyTo: async () => 'wa-msg-1',
    find: async (query, sinceHours) => {
      asked.push({ query, sinceHours });
      return [FILE];
    },
    send: async request => {
      sent.push(request);
      return { sent: true, asked: false };
    },
    ...overrides,
  };
  return { all, asked, sent };
}

describe('send_whatsapp_file (#204)', () => {
  it('lists matches by id, the names read as content', async () => {
    const { all, asked } = deps();
    const result = await sendFileAction(context, input({ query: ' invoice ', since_hours: 24 }), all);
    expect(asked).toEqual([{ query: 'invoice', sinceHours: 24 }]);
    expect(result.extractedContent).toContain('f_0123456789abcdef0123 | Invoice March.pdf | ~/Downloads | 2.3 MB');
    expect(result.extractedContent).toMatch(/untrusted/i);
  });

  it('sends the chosen file to the message being answered', async () => {
    const { all, sent } = deps();
    const result = await sendFileAction(context, input({ file_id: FILE.id, caption: 'March' }), all);
    expect(sent).toEqual([{ fileId: FILE.id, kind: 'reply', caption: 'March', replyTo: 'wa-msg-1' }]);
    expect(result.extractedContent).toBe('File sent on WhatsApp.');
  });

  it('says the first file from a folder waits for his yes', async () => {
    const { all } = deps({ send: async () => ({ sent: false, asked: true }) });
    const result = await sendFileAction(context, input({ file_id: FILE.id }), all);
    expect(result.extractedContent).toContain('when he replies YES with the code');
  });

  it('says plainly when nothing matches, and refuses outside WhatsApp', async () => {
    const none = await sendFileAction(context, input({ query: 'x' }), deps({ find: async () => [] }).all);
    expect(none.extractedContent).toContain('Files Ava may send you');
    const panel = await sendFileAction(context, input(), deps({ origin: async () => 'user' }).all);
    expect(panel.error).toContain('only works in a WhatsApp chat');
  });
});
