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

/** "2026-12-14": the day on his clock (the Mac's zone unless one is given), never UTC's, which is a day behind at 00:30 in Lagos. */
export function localDay(at: number, timeZone: string = Intl.DateTimeFormat().resolvedOptions().timeZone): string {
  return new Date(at).toLocaleDateString('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
}
