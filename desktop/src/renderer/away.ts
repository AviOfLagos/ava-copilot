/**
 * Whether Ava's window is the one he is using. While it is not, `data-away` is on the page's root and the orb's slow
 * breath holds still (styles.css): a breath runs every frame, which kept the window at 5–10% CPU all day while it sat
 * behind his other windows. What shows work (the thinking orb, a recording, a running task) never stops.
 */
interface FocusTarget {
  addEventListener(type: 'focus' | 'blur', listener: () => void): void;
  removeEventListener(type: 'focus' | 'blur', listener: () => void): void;
}

export function markAway(
  root: { toggleAttribute(name: string, on: boolean): unknown },
  win: FocusTarget,
  focused: () => boolean,
) {
  const mark = () => root.toggleAttribute('data-away', !focused());
  win.addEventListener('focus', mark);
  win.addEventListener('blur', mark);
  mark();
  return () => {
    win.removeEventListener('focus', mark);
    win.removeEventListener('blur', mark);
  };
}
