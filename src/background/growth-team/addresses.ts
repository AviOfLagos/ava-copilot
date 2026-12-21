import { canonicalEmail, teamStore } from '@extension/storage';
import { isEmail, isPersonalMailbox } from '@src/shared/lib/protocol/mail';

/**
 * Who an email may go to (docs/growth-team.md, Part 12), checked in the queue itself so no path around it exists:
 * a work address, never a personal mailbox, and never one on the do-not-write list. Addresses are compared in one
 * canonical form (lower case, no "+tag"), the same form the list and the contacts are kept in.
 */

export { isEmail, isPersonalMailbox };

/** Why an email may not go to this address, or null when it may. */
export async function addressRefusal(address: string): Promise<string | null> {
  if (!isEmail(address)) return `"${address}" is not an email address.`;
  if (isPersonalMailbox(address)) {
    return `${canonicalEmail(address).split('@')[1]} is a personal mailbox. Outreach goes to work addresses found on a public, relevant page only.`;
  }
  const suppressed = await teamStore.suppressed(address);
  if (suppressed) return `That address asked not to be written to (${suppressed.why}); no agent writes to it again.`;
  return null;
}
