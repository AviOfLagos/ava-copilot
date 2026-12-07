// The self-test's record (#174), kept in storage.local: names, times and short reasons only. No side effects on
// import, so the meeting code can stamp what it saw on a call.
import { createLogger } from '../log';
import { record } from './health';
import type { CheckOutcome, ConnectionHealth, ConnectionId } from './health';

const logger = createLogger('SelfTest');
const KEY = 'connectionHealth';

export async function load(): Promise<ConnectionHealth> {
  const stored = (await chrome.storage.local.get(KEY))[KEY];
  return stored && typeof stored === 'object' ? (stored as ConnectionHealth) : {};
}

// Writes one after another, so the daily run and a Meet stamp landing together both stay
let writing: Promise<unknown> = Promise.resolve();
export function update(change: (health: ConnectionHealth) => ConnectionHealth): Promise<ConnectionHealth> {
  const next = writing.then(async () => {
    const health = change(await load());
    await chrome.storage.local.set({ [KEY]: health });
    return health;
  });
  writing = next.catch(() => undefined);
  return next;
}

/** Records one connection's outcome from elsewhere (the Meet self marker, read on each call). Never throws. */
export function stampConnection(id: ConnectionId, outcome: CheckOutcome): void {
  void update(health => record(health, id, outcome, Date.now())).catch(error =>
    logger.warning('Could not record a connection check', error),
  );
}
