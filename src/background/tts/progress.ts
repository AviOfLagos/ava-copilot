/**
 * How far the sound playing in the offscreen document has got. Each reading names a track, the offscreen document
 * reports shares of it, and only the engine still listening to that track hears them: a late report from a reading
 * that was paused or skipped goes nowhere.
 */

const listeners = new Map<string, (share: number) => void>();
let next = 0;

export function followTrack(listener: (share: number) => void): { track: string; done: () => void } {
  const track = `read-${Date.now()}-${next++}`;
  listeners.set(track, listener);
  return { track, done: () => void listeners.delete(track) };
}

export function reportProgress(track: unknown, share: unknown): void {
  if (typeof track !== 'string' || typeof share !== 'number' || !Number.isFinite(share)) return;
  listeners.get(track)?.(Math.min(1, Math.max(0, share)));
}
