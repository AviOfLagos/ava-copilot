import { describe, expect, it } from 'vitest';
import { badgeText, chatSides, isRoomy } from '../chat/layout';

// The calmer chat: side panes when roomy, drawers below, and the context pane only once it has something
describe('chat layout', () => {
  it('counts the room at his text size', () => {
    expect(isRoomy(1600, 1)).toBe(true);
    expect(isRoomy(1280, 1)).toBe(false);
    // 1600 px at 150% has the room of 1067 px
    expect(isRoomy(1600, 1.5)).toBe(false);
    expect(isRoomy(1400, 0)).toBe(true);
  });

  it('keeps his panes beside the thread when roomy, the context pane only with something in it', () => {
    const base = { roomy: true, listOpen: true, contextOpen: true, drawer: null } as const;
    expect(chatSides({ ...base, hasContext: true })).toEqual({
      listPane: true,
      contextPane: true,
      listDrawer: false,
      contextDrawer: false,
    });
    expect(chatSides({ ...base, hasContext: false }).contextPane).toBe(false);
    // A drawer left from a smaller window is never drawn in a roomy one
    expect(chatSides({ ...base, hasContext: true, drawer: 'list' }).listDrawer).toBe(false);
  });

  it('turns them into drawers, closed until he opens one, in a smaller window', () => {
    const base = { roomy: false, listOpen: true, contextOpen: true, hasContext: true } as const;
    expect(chatSides({ ...base, drawer: null })).toEqual({
      listPane: false,
      contextPane: false,
      listDrawer: false,
      contextDrawer: false,
    });
    expect(chatSides({ ...base, drawer: 'list' }).listDrawer).toBe(true);
    expect(chatSides({ ...base, drawer: 'context' }).contextDrawer).toBe(true);
    expect(chatSides({ ...base, hasContext: false, drawer: 'context' }).contextDrawer).toBe(false);
  });

  it('caps a badge at 99+', () => {
    expect(badgeText(9)).toBe('9');
    expect(badgeText(99)).toBe('99');
    expect(badgeText(2137)).toBe('99+');
  });
});
