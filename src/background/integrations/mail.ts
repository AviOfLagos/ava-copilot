import { productStore, teamStore } from '@extension/storage';
import type { ConnectorRecord } from '@extension/storage';
import { isMailConnector, mailAddress, sendsMail } from '@src/shared/lib/protocol/mail';
import { needsCompanion } from './companion';
import type { ConnectorCaller } from './companion';
import type { CallScope } from './service';

/**
 * An agent's email (#79, docs/growth-team.md Part 12). Ava Brain keeps the limits for every NexMail send an agent
 * makes (companion/src/connectors/mail-limits.ts); this side names the agent and its product's sender, refuses an
 * address on this browser's do-not-write list before anything leaves, and refuses an agent's send through a NexMail
 * connector added here directly, which would pass none of the limits.
 */

const RECIPIENTS = ['to', 'cc', 'bcc'] as const;

function recipients(args: Record<string, unknown>): string[] {
  return RECIPIENTS.flatMap(name => {
    const value = args[name];
    const list = typeof value === 'string' ? value.split(/[,;]/) : Array.isArray(value) ? value : [];
    return list.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()));
  });
}

export async function agentMailCheck(
  connector: Pick<ConnectorRecord, 'name' | 'url' | 'kind'>,
  tool: string,
  args: Record<string, unknown>,
  scope: CallScope,
): Promise<{ refused: string } | { caller?: ConnectorCaller }> {
  if (!scope.agentId) return {};
  const product = await productStore.forWorkspace(scope.workspaceId).catch(() => undefined);
  const caller: ConnectorCaller = { agent: scope.agentId, sender: product?.email?.from?.trim() || null };
  if (!isMailConnector({ name: connector.name, url: connector.url ?? '' }) || !sendsMail(tool)) return { caller };
  if (!needsCompanion(connector)) {
    return {
      refused:
        "An agent's email goes through NexMail in the Ava app, where its sending limits are kept. Connect NexMail there, not here.",
    };
  }
  // The product's address, shown on the card, so what he approves is what goes; Ava Brain refuses any other
  if (caller.sender && (typeof args.from !== 'string' || !args.from.trim())) args.from = caller.sender;
  for (const address of recipients(args)) {
    const stopped = await teamStore.suppressed(mailAddress(address));
    if (stopped) {
      return {
        refused: `${mailAddress(address)} asked not to be written to (${stopped.why}); no agent emails it again.`,
      };
    }
  }
  return { caller };
}
