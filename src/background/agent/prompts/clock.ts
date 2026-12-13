/**
 * "Now" as the model is told it: on the user's own clock, with the zone named, so "what time is it" is answered in
 * their time and never converted. It was once `toISOString()`, which is UTC, and Ava answered an hour behind in Lagos.
 */
export function clockLine(at: number = Date.now(), timeZone?: string): string {
  const zone = knownZone(timeZone) ?? knownZone(Intl.DateTimeFormat().resolvedOptions().timeZone) ?? 'UTC';
  const date = new Date(at);
  const day = date.toLocaleDateString('en-GB', {
    timeZone: zone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const time = date.toLocaleTimeString('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const offset =
    new Intl.DateTimeFormat('en-GB', { timeZone: zone, timeZoneName: 'longOffset' })
      .formatToParts(date)
      .find(part => part.type === 'timeZoneName')?.value ?? 'GMT';
  // "GMT+01:00" reads as UTC+01:00; plain "GMT" is UTC itself
  const utc = /^GMT(?:[+-]00:00)?$/.test(offset) ? 'UTC' : offset.replace('GMT', 'UTC');
  return `${day}, ${time} (${zone}, ${utc})`;
}

function knownZone(name: string | undefined): string | null {
  if (!name) return null;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: name });
    return name;
  } catch {
    return null;
  }
}
