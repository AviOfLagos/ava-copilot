// JavaScript dialogs: alert, confirm, prompt and "Leave site?" (#267).
//
// While one is open the page's scripts stand still: a click that opened it never returns, and reading the page
// hangs. Before, the agent's click timed out, its second try waited for ever, and the task stalled. Now the
// dialog is noticed the moment it opens, the action that opened it ends there, the page state names it instead of
// reading the frozen page, and the agent answers it with `handle_dialog`.
import type { Page as PuppeteerPage } from 'puppeteer-core/internal/api/Page.js';
import type { Dialog } from 'puppeteer-core/internal/api/Dialog.js';
import { createLogger } from '@src/background/log';

const logger = createLogger('Dialogs');

export interface OpenDialog {
  type: 'alert' | 'confirm' | 'prompt' | 'beforeunload';
  message: string;
  defaultValue: string;
  /** Which dialog of this tab it is: an approval given for one dialog never answers the next. */
  seq: number;
}

export class DialogWatcher {
  private dialog: Dialog | null = null;
  private seq = 0;
  private waiters: Array<(dialog: OpenDialog) => void> = [];

  constructor(page: PuppeteerPage) {
    page.on('dialog', (dialog: Dialog) => this.opened(dialog));
    // A dialog the person answered in the browser, or one a reload swept away, is gone with its page
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) this.dialog = null;
    });
  }

  private opened(dialog: Dialog): void {
    const type = dialog.type() as OpenDialog['type'];
    if (type === 'beforeunload') {
      // "Leave site?": the agent already chose to leave the page
      dialog.accept().catch(error => logger.warning('Could not accept a beforeunload dialog', error));
      return;
    }
    this.dialog = dialog;
    this.seq++;
    const open = this.current()!;
    for (const waiter of this.waiters.splice(0)) waiter(open);
  }

  /** The dialog that is open, if any. */
  current(): OpenDialog | null {
    if (!this.dialog) return null;
    return {
      type: this.dialog.type() as OpenDialog['type'],
      message: this.dialog.message(),
      defaultValue: this.dialog.defaultValue(),
      seq: this.seq,
    };
  }

  /** A promise that resolves when a dialog opens (at once if one is open), and a way to stop waiting. */
  next(): { opened: Promise<OpenDialog>; stop: () => void } {
    const open = this.current();
    if (open) return { opened: Promise.resolve(open), stop: () => undefined };
    let waiter: (dialog: OpenDialog) => void = () => undefined;
    const opened = new Promise<OpenDialog>(resolve => {
      waiter = resolve;
      this.waiters.push(resolve);
    });
    return { opened, stop: () => (this.waiters = this.waiters.filter(w => w !== waiter)) };
  }

  /** Accepts (with text, for a prompt) or dismisses the open dialog. */
  async answer(accept: boolean, text?: string): Promise<OpenDialog | null> {
    const dialog = this.dialog;
    const open = this.current();
    if (!dialog) return null;
    this.dialog = null;
    try {
      if (accept) await dialog.accept(text);
      else await dialog.dismiss();
    } catch (error) {
      // Answered already (by the person, in the browser): it is closed either way
      logger.info('The dialog was already closed', error);
    }
    return open;
  }
}

/** One line for the page state and the action result, the dialog's own words marked as page content. */
export function describeDialog(open: OpenDialog, wrap: (text: string) => string): string {
  const what =
    open.type === 'alert'
      ? 'An alert'
      : open.type === 'confirm'
        ? 'A confirm dialog (OK or Cancel)'
        : 'A prompt dialog (it asks for text)';
  return `${what} is open on this page and blocks it until it is answered. It says: ${wrap(open.message)}\nAnswer it with handle_dialog: accept true for OK, false for Cancel. Nothing else on the page can be used until then.`;
}
