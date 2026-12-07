/**
 * What the window may be granted. Everything is refused except the microphone and notifications, and only for the
 * app's own page; the microphone only for sound (docs/desktop-voice.md, V2): no camera, no screen, nothing for a page
 * that is not Ava's. Notifications are the Mac's own, for what waits on him (docs/desktop-parity.md).
 */
export function allowPermission(
  permission: string,
  details: { requestingUrl?: string; mediaTypes?: string[] },
  appPage: string,
): boolean {
  if (permission !== 'media' && permission !== 'notifications') return false;
  if (!details.requestingUrl || details.requestingUrl.split(/[?#]/)[0] !== appPage) return false;
  if (permission === 'notifications') return true;
  const types = details.mediaTypes ?? [];
  return types.length > 0 && types.every(type => type === 'audio');
}
