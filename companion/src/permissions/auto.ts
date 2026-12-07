/**
 * Auto mode in the window (#211, the extension's #188): his "don't ask me in this chat". A step of Ava's own that he
 * set to Ask first goes ahead (permissions/gate.ts), logged and marked in the chat. Plain code decides, never the model.
 *
 * Always asks, Auto or not:
 * - a send to another person (send_whatsapp asks in its own code; that rule is in code, not a setting);
 * - a connected service's tool set to Ask first (connectorToolFor): its name cannot tell whether it sends, shares,
 *   pays or deletes, so it is never guessed;
 * - anything in a turn that read outside content: a page or file cannot widen what goes ahead.
 *
 * The switch is written only by his click in the window (chats.auto route). Nothing a page, file or model says can
 * turn it on, and an agent's, routine's or WhatsApp run never uses it.
 */

/** What the window says still asks while Auto is on. Kept in step with desktop/src/renderer/chat/ChatTop.tsx. */
export const AUTO_STILL_ASKS =
  'Sending to someone, your connected services, and anything after Ava read a page or file still ask you.';
