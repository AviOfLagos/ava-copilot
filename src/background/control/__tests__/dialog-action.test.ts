import { describe, expect, it, vi } from 'vitest';
import type { AgentContext } from '@src/background/agent/types';
import type Page from '@src/background/browser/page';
import { handleDialogAction, noteDialogFromClick } from '../actions';
import type { OpenDialog } from '../dialogs';

function setUp(open: OpenDialog | null) {
  const answers: Array<{ accept: boolean; text?: string }> = [];
  const page = {
    openDialog: () => open,
    answerDialog: vi.fn(async (accept: boolean, text?: string) => {
      answers.push({ accept, text });
      return open;
    }),
  } as unknown as Page;
  const context = {
    browserContext: { getCurrentPage: async () => page },
    emitEvent: vi.fn(),
  } as unknown as AgentContext;
  return { page, context, answers };
}

const confirm = (message: string): OpenDialog => ({ type: 'confirm', message, defaultValue: '' });

describe('handle_dialog', () => {
  it('says so when no dialog is open', async () => {
    const { context } = setUp(null);
    const result = await handleDialogAction(context, { intent: '', accept: true });
    expect(result.error).toMatch(/No dialog is open/);
  });

  it('accepts an ordinary confirm', async () => {
    const { context, answers } = setUp(confirm('Clear all filters?'));
    const result = await handleDialogAction(context, { intent: '', accept: true });
    expect(result.error).toBeFalsy();
    expect(answers).toEqual([{ accept: true, text: undefined }]);
  });

  it('cancels a confirm that deletes, unless the click that opened it was approved', async () => {
    const { context, answers } = setUp(confirm('Delete this item? This cannot be undone.'));
    const refused = await handleDialogAction(context, { intent: '', accept: true });
    expect(refused.error).toMatch(/commits: true/);
    expect(answers).toEqual([{ accept: false, text: undefined }]);
  });

  it('accepts a confirm that deletes when the user approved the click that opened it', async () => {
    const { page, context, answers } = setUp(confirm('Delete this item?'));
    noteDialogFromClick(page, true);
    const result = await handleDialogAction(context, { intent: '', accept: true });
    expect(result.error).toBeFalsy();
    expect(answers).toEqual([{ accept: true, text: undefined }]);
  });

  it('may always cancel, and types into a prompt', async () => {
    const { context, answers } = setUp({ type: 'prompt', message: 'Name the list', defaultValue: '' });
    await handleDialogAction(context, { intent: '', accept: true, text: 'Groceries' });
    expect(answers).toEqual([{ accept: true, text: 'Groceries' }]);
    const deleting = setUp(confirm('Delete everything?'));
    const result = await handleDialogAction(deleting.context, { intent: '', accept: false });
    expect(result.error).toBeFalsy();
    expect(deleting.answers).toEqual([{ accept: false, text: undefined }]);
  });
});
