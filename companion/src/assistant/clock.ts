/**
 * "Now" as Ava's model is told it: his clock, with the zone named ("Sunday, 13 December 2026 at 05:00 (Africa/Lagos,
 * UTC+01:00)"), so the time is said back as it is and never converted from a zone the model guesses.
 */
export function promptNow(at: number, timeZone: string): string {
  const date = new Date(at);
  const when = date.toLocaleString('en-GB', { timeZone, dateStyle: 'full', timeStyle: 'short' });
  const offset =
    new Intl.DateTimeFormat('en-GB', { timeZone, timeZoneName: 'longOffset' })
      .formatToParts(date)
      .find(part => part.type === 'timeZoneName')?.value ?? 'GMT';
  return `${when} (${timeZone}, ${/^GMT(?:[+-]00:00)?$/.test(offset) ? 'UTC' : offset.replace('GMT', 'UTC')})`;
}
