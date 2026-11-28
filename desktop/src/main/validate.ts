import {
  assistantModelSchema,
  DESKTOP_TEXT_MAX,
  desktopAgentCommandRequestSchema,
  desktopChatIdSchema,
} from '@protocol';
import type { AssistantModel, DesktopAgentCommandRequest } from '@protocol';

/** What the window sends is checked here too: the main process trusts nothing from a page. */
export function isChatId(value: unknown): value is string {
  return desktopChatIdSchema.safeParse(value).success;
}

/** The words to send, trimmed, or null when there are none or too many. */
export function checkText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const words = value.trim();
  return words && words.length <= DESKTOP_TEXT_MAX ? words : null;
}

/** An ask's id as Ava Brain makes them ("ka_" + base64url). */
export const isKeysAskId = (value: unknown): value is string =>
  typeof value === 'string' && /^ka_[A-Za-z0-9_-]{8,40}$/.test(value);

/** An agent's name as Ava Keys cleans it (lower case, digits, . _ -). */
export const isAgentName = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9._-]{1,24}$/.test(value);

/** His click on the Agents screen, as Ava Brain takes it (without the request id, added in main), or null. */
export function checkAgentClick(value: unknown): Omit<DesktopAgentCommandRequest, 'requestId'> | null {
  const parsed = desktopAgentCommandRequestSchema.omit({ requestId: true }).strict().safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Ava's model as he set it in Settings, or null when it is not one; `undefined` model means "forget it". */
export function checkModelSet(model: unknown, key: unknown): { model: AssistantModel | null; key?: string } | null {
  if (key !== undefined && (typeof key !== 'string' || key.length > 500 || /[\s\u0000-\u001f]/.test(key.trim()))) {
    return null;
  }
  const words = typeof key === 'string' && key.trim() ? key.trim() : undefined;
  if (model === null) return { model: null };
  const parsed = assistantModelSchema.strict().safeParse(model);
  if (!parsed.success) return null;
  const url = new URL(parsed.data.baseUrl);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  // The key never goes in the clear: http only to a model on this Mac
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
  return { model: parsed.data, key: words };
}
