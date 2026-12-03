import { ATTACHMENT_IMAGE_MAX, ATTACHMENT_TEXT_MAX, ATTACHMENTS_MAX, ATTACHMENTS_TOTAL_MAX } from '@protocol';
import type { ChatAttachment } from '@protocol';

/**
 * Files and pictures he attaches to a message (docs/desktop-chat-parity.md): dropped, pasted or picked. Text files go
 * as their words; pictures are shrunk in the window to fit the view door, and go to the model with that message.
 * Anything else is refused with a plain reason.
 */

const TEXT_NAMES =
  /\.(txt|md|markdown|csv|tsv|json|ya?ml|xml|html?|css|js|jsx|ts|tsx|py|rb|go|rs|java|kt|swift|c|h|cpp|sh|sql|log|ini|toml|env\.example)$/i;
// The longest side of a picture the models read well
const IMAGE_SIDE = 1568;

export type Picked = { ok: true; file: ChatAttachment } | { ok: false; name: string; why: string };

export function isText(file: { name: string; type: string }): boolean {
  return file.type.startsWith('text/') || file.type === 'application/json' || TEXT_NAMES.test(file.name);
}

/** Whether these may go together, and why not. */
export function canAdd(current: ChatAttachment[], next: ChatAttachment): string | null {
  if (current.length >= ATTACHMENTS_MAX) return `Up to ${ATTACHMENTS_MAX} files go with one message.`;
  const total = current.reduce((sum, file) => sum + file.content.length, 0) + next.content.length;
  if (total > ATTACHMENTS_TOTAL_MAX) return 'These are too big together. Send this one in its own message.';
  return null;
}

export async function readAttachment(file: File): Promise<Picked> {
  const name = file.name || (file.type.startsWith('image/') ? 'Pasted picture' : 'Pasted file');
  if (file.type.startsWith('image/')) {
    try {
      const content = await shrink(file);
      if (content.length > ATTACHMENT_IMAGE_MAX)
        return { ok: false, name, why: 'This picture is too big, even made smaller.' };
      return { ok: true, file: { kind: 'image', name, mime: 'image/jpeg', size: file.size, content } };
    } catch {
      return { ok: false, name, why: 'This picture could not be read.' };
    }
  }
  if (isText(file)) {
    const text = await file.text();
    if (text.length > ATTACHMENT_TEXT_MAX) {
      return {
        ok: false,
        name,
        why: `This file is too long (over ${Math.round(ATTACHMENT_TEXT_MAX / 1000)} thousand characters).`,
      };
    }
    return { ok: true, file: { kind: 'text', name, mime: file.type || 'text/plain', size: file.size, content: text } };
  }
  return { ok: false, name, why: 'Ava reads text files and pictures. Copy the words from this one instead.' };
}

/** A picture drawn smaller as a JPEG, as base64 without the data: prefix. */
async function shrink(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  let side = IMAGE_SIDE;
  let quality = 0.85;
  try {
    for (let attempt = 0; attempt < 6; attempt++) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('no canvas');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const base64 = canvas.toDataURL('image/jpeg', quality).split(',')[1] ?? '';
      if (base64.length <= ATTACHMENT_IMAGE_MAX) return base64;
      side = Math.round(side * 0.75);
      quality = Math.max(0.5, quality - 0.1);
    }
  } finally {
    bitmap.close();
  }
  throw new Error('too big');
}

export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
