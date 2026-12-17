import { describe, expect, it } from 'vitest';
import {
  emptyLine,
  filingFor,
  scopeChoices,
  scopeFilter,
  shownWorkspace,
  workspaceLabel,
} from '../chat/chat-workspace';
import { statsOf } from '../views/workspace/place-text';

const ALPHA = { id: 'ws_alpha', name: 'Alpha' };

describe('Chats in workspaces (#418)', () => {
  it('lists the chosen workspace, General or every chat', () => {
    expect(scopeFilter('here', 'ws_alpha')).toEqual({ workspace: 'ws_alpha' });
    expect(scopeFilter('general', 'ws_alpha')).toEqual({ workspace: null });
    expect(scopeFilter('all', 'ws_alpha')).toEqual({});
    // No workspaces yet: nothing hides
    expect(scopeFilter('here', null)).toEqual({});
    expect(scopeChoices(null)).toEqual([]);
    expect(scopeChoices(ALPHA).map(choice => choice.label)).toEqual(['Alpha', 'General', 'All chats']);
  });

  it('files a new chat where he chose, else where he is', () => {
    expect(filingFor(undefined, 'ws_alpha')).toBe('ws_alpha');
    expect(filingFor(null, 'ws_alpha')).toBeNull();
    expect(filingFor('ws_beta', 'ws_alpha')).toBe('ws_beta');
    expect(filingFor(undefined, null)).toBeNull();
  });

  it('shows a workspace that is gone as General', () => {
    expect(shownWorkspace('ws_alpha', [ALPHA])).toBe('ws_alpha');
    expect(shownWorkspace('ws_gone', [ALPHA])).toBe('');
    expect(shownWorkspace(null, [ALPHA])).toBe('');
    expect(workspaceLabel('ws_gone', [ALPHA])).toBe('General');
    expect(workspaceLabel('ws_alpha', [ALPHA])).toBe('Alpha');
  });

  it('says why the list is empty', () => {
    expect(emptyLine('here', ALPHA, false)).toContain('No chats in Alpha yet');
    expect(emptyLine('here', ALPHA, true)).toBe('No chat matches that.');
    expect(emptyLine('general', ALPHA, false)).toBe('No chats in General.');
  });

  it('counts Ava Brain chats with the browser’s in the overview', () => {
    const workspace = {
      id: 'ws_alpha',
      name: 'Alpha',
      about: '',
      keywords: [],
      accounts: {},
      isDefault: true,
      counts: { task: 1, thread: 1, meeting: 0, kb: 0 },
      items: [],
    };
    expect(statsOf(workspace, 2)[0]).toEqual({ label: 'chats', value: 3 });
    expect(statsOf({ ...workspace, counts: { ...workspace.counts, thread: 0 } }, 1)[0]).toEqual({
      label: 'chat',
      value: 1,
    });
  });
});
