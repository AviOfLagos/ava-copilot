import { getKnowledgeBase } from '../kb/shared';
import { createLogger } from '../log';

const logger = createLogger('WhatsappKb');

/**
 * Indexes a WhatsApp chat's transcript into the knowledge base, so a later question ("what did X say
 * last week") can be answered without re-reading the live page. Saved under `saveDocument` (docs/task.md,
 * #259): a stable id per chat means re-reading it replaces the old transcript instead of duplicating it.
 * Fire-and-forget, like `learnFromWhatsapp` (../people/sources.ts): indexing must never block or fail a
 * read/draft action.
 */
export async function indexWhatsappChat(chat: string, text: string, workspaceId: string | null): Promise<void> {
  const name = chat.trim();
  const body = text.trim();
  if (!name || !body) return;
  const kb = getKnowledgeBase();
  if (!kb) return;
  const sourceId = `whatsapp:${name.toLowerCase()}`;
  try {
    await kb.saveDocument({
      sourceId,
      title: `WhatsApp: ${name}`,
      url: '',
      text: body,
      workspaceId,
    });
  } catch (error) {
    logger.warning('Could not index a WhatsApp chat', error);
  }
}
