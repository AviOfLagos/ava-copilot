import { describe, expect, it, vi } from 'vitest';

/** indexWhatsappChat (#259): a WhatsApp transcript reaches the knowledge base through saveDocument, under a
 * stable per-chat id so re-reading the chat replaces it instead of duplicating it, and never throws on failure. */

const saved = vi.hoisted(() => [] as unknown[]);
const kb = vi.hoisted(() => ({
  saveDocument: vi.fn(async (doc: unknown) => {
    saved.push(doc);
    return doc;
  }),
}));
let shared: typeof kb | null = kb;
vi.mock('../../kb/shared', () => ({ getKnowledgeBase: () => shared }));

const { indexWhatsappChat } = await import('../kb');

describe('indexWhatsappChat', () => {
  it('saves the transcript under a stable, lowercased chat id', async () => {
    await indexWhatsappChat('Jane Doe', 'Jane: hey\nMe: hi', 'ws1');
    expect(saved).toEqual([
      {
        sourceId: 'whatsapp:jane doe',
        title: 'WhatsApp: Jane Doe',
        url: '',
        text: 'Jane: hey\nMe: hi',
        workspaceId: 'ws1',
      },
    ]);
  });

  it('does nothing for an empty chat name or empty text', async () => {
    await indexWhatsappChat('  ', 'hello', 'ws1');
    await indexWhatsappChat('Jane', '   ', 'ws1');
    expect(kb.saveDocument).not.toHaveBeenCalled();
  });

  it('does nothing when no knowledge base is set yet', async () => {
    shared = null;
    await expect(indexWhatsappChat('Jane', 'hi', 'ws1')).resolves.toBeUndefined();
    shared = kb;
  });

  it('never throws when saveDocument fails', async () => {
    kb.saveDocument.mockRejectedValueOnce(new Error('boom'));
    await expect(indexWhatsappChat('Jane', 'hi', 'ws1')).resolves.toBeUndefined();
  });
});
