/**
 * What the window may be granted. Everything is refused except the microphone, and only for the app's own page,
 * only for sound (docs/desktop-voice.md, V2): no camera, no screen, nothing for a page that is not Ava's.
 */
export function allowPermission(
  permission: string,
  details: { requestingUrl?: string; mediaTypes?: string[] },
  appPage: string,
): boolean {
  if (permission !== 'media') return false;
  if (!details.requestingUrl || details.requestingUrl.split(/[?#]/)[0] !== appPage) return false;
  const types = details.mediaTypes ?? [];
  return types.length > 0 && types.every(type => type === 'audio');
}
