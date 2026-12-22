/**
 * Runs in the WhatsApp Web page (injected with chrome.scripting, so it must use nothing from outside itself).
 * It carries no message text: it only pokes the background when the page changes, and the background decides
 * whether the open chat may be read at all.
 */
export const installObserver = (): boolean => {
  const w = window as unknown as { __avaChatWatcher?: boolean };
  if (w.__avaChatWatcher) return false;
  w.__avaChatWatcher = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const observer = new MutationObserver(() => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        void chrome.runtime.sendMessage({ type: 'chat_watcher_poke' });
      } catch {
        // The extension was reloaded: this page's observer is stale
        observer.disconnect();
        w.__avaChatWatcher = false;
      }
    }, 600);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return true;
};

/**
 * Types a reply, and clicks send when asked, in ONE injection that first checks the open chat is still the one the
 * reply is for. If the owner switched chats meanwhile nothing is typed. Self-contained: it runs in the page.
 */
export const typeIfChat = (arg: {
  sel: Record<string, string[]>;
  chat: string;
  text: string;
  send: boolean;
}): { ok: boolean; reason?: string } => {
  const find = (key: string): HTMLElement | null => {
    for (const selector of arg.sel[key] ?? []) {
      try {
        const found = document.querySelector(selector) as HTMLElement | null;
        if (found) return found;
      } catch {
        // Next selector
      }
    }
    return null;
  };
  const header = find('chatHeader');
  const open = (header?.getAttribute('title') || header?.textContent || '').trim().toLowerCase();
  if (!open || open !== arg.chat.trim().toLowerCase()) return { ok: false, reason: 'chat changed' };
  const composer = find('composer');
  if (!composer) return { ok: false, reason: 'no box' };
  composer.focus();
  document.execCommand('selectAll', false);
  document.execCommand('delete', false);
  arg.text.split('\n').forEach((line, index) => {
    if (index > 0) document.execCommand('insertLineBreak', false);
    if (line) document.execCommand('insertText', false, line);
  });
  if (arg.send) {
    const found = find('sendButton');
    const button = (found?.closest('button, [role="button"]') as HTMLElement | null) ?? found;
    if (!button) return { ok: false, reason: 'no send button' };
    button.click();
  }
  return { ok: true };
};
