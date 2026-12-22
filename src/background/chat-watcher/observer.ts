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
