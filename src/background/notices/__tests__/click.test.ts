import { beforeEach, describe, expect, it, vi } from 'vitest';

const openPanelInWindow = vi.fn(async () => undefined);
vi.mock('../../threads/tabPanels', () => ({ openPanelInWindow }));

describe('a notification’s click', () => {
  let session: Record<string, unknown>;
  const clear = vi.fn(async () => true);
  const focus = vi.fn(async () => undefined);

  beforeEach(() => {
    session = {
      'notification-targets': { 'inbox:a': { kind: 'inbox', itemId: 'a' } },
    };
    openPanelInWindow.mockClear();
    clear.mockClear();
    vi.stubGlobal('chrome', {
      notifications: { clear, onClicked: { addListener: vi.fn() } },
      windows: { getLastFocused: vi.fn(async () => ({ id: 7 })), update: focus },
      storage: {
        session: {
          get: vi.fn(async (key: string) => (key in session ? { [key]: session[key] } : {})),
          set: vi.fn(async (values: Record<string, unknown>) => Object.assign(session, values)),
        },
      },
    });
  });

  it('opens the panel in the window he is in and leaves the item for it', async () => {
    const { onNotificationClicked } = await import('../click');
    await onNotificationClicked('inbox:a');
    expect(session['open-target']).toMatchObject({ kind: 'inbox', itemId: 'a' });
    expect(openPanelInWindow).toHaveBeenCalledWith(7);
    expect(focus).toHaveBeenCalledWith(7, { focused: true });
    expect(clear).toHaveBeenCalledWith('inbox:a');
  });

  it('leaves a notification without a target to its own feature', async () => {
    const { onNotificationClicked } = await import('../click');
    await onNotificationClicked('brief');
    expect(session['open-target']).toBeUndefined();
    expect(openPanelInWindow).not.toHaveBeenCalled();
  });
});
