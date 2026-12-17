/**
 * How the chat page shares its width (the calmer chat, after #435): in a roomy window the chats list and the context
 * pane sit beside the thread, as he left them; below ROOMY they are drawers over the thread, closed until he opens one.
 * The context pane only takes room once it has something to show.
 */

// Wide enough for the tree, the chats list, a readable thread and the context pane side by side, in CSS pixels
export const ROOMY_PX = 1400;

/**
 * Whether the window is roomy at his text size: a larger Text size zooms the page, so a 1600 px window at 150% has
 * the room of a 1067 px one.
 */
export function isRoomy(windowWidth: number, zoom: number): boolean {
  return windowWidth / (zoom > 0 ? zoom : 1) >= ROOMY_PX;
}

export type ChatDrawer = 'list' | 'context' | null;

export interface ChatSides {
  listPane: boolean;
  contextPane: boolean;
  listDrawer: boolean;
  contextDrawer: boolean;
}

export function chatSides({
  roomy,
  listOpen,
  contextOpen,
  hasContext,
  drawer,
}: {
  roomy: boolean;
  // His choice for a roomy window, kept between launches
  listOpen: boolean;
  contextOpen: boolean;
  // The context pane has something in it
  hasContext: boolean;
  // The drawer open now, in a smaller window
  drawer: ChatDrawer;
}): ChatSides {
  if (roomy)
    return { listPane: listOpen, contextPane: contextOpen && hasContext, listDrawer: false, contextDrawer: false };
  return {
    listPane: false,
    contextPane: false,
    listDrawer: drawer === 'list',
    contextDrawer: drawer === 'context' && hasContext,
  };
}

/** A count for a badge: past 99 the exact number is noise. */
export function badgeText(count: number): string {
  return count > 99 ? '99+' : String(count);
}
