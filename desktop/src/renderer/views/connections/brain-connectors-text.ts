import { brainConnectorWidens } from '@protocol';
import type { BrainConnector, BrainConnectorChange, MirrorTool } from '@protocol';

/** Words for "Connectors in Ava" (docs/desktop-app.md §7.12). Plain functions, tested on their own. */

export const BRAIN_SECTION = 'Connectors in Ava (this Mac)';

export const BRAIN_STATUS_WORDS: Record<BrainConnector['status'], string> = {
  connecting: 'Connecting…',
  connected: 'Connected',
  needs_auth: 'Needs sign-in',
  error: 'Not working',
  disabled: 'Off',
};

export const AUTH_WORDS: Record<BrainConnector['authKind'], string> = {
  none: 'None',
  token: 'A token I paste',
  oauth: 'Sign in with the service (opens your browser)',
};

export function brainConnectorHint(connector: BrainConnector): string {
  const parts = [BRAIN_STATUS_WORDS[connector.status], connector.host];
  if (connector.status === 'connected') {
    const allowed = connector.tools.filter(tool => tool.policy !== 'off' && tool.state === 'ok').length;
    parts.push(`${connector.tools.length} tools, ${allowed} allowed`);
  }
  if (connector.lastError) parts.push(connector.lastError);
  return parts.join(' · ');
}

/** What he can do next to make it work, if anything. */
export function nextStep(connector: BrainConnector): 'sign-in' | 'token' | 'reconnect' | null {
  if (!connector.enabled) return null;
  if (connector.authKind === 'oauth' && connector.status === 'needs_auth') return 'sign-in';
  if (connector.authKind === 'token' && connector.status === 'needs_auth') return 'token';
  if (connector.status === 'error') return 'reconnect';
  return null;
}

export function policyNow(connectors: BrainConnector[], change: BrainConnectorChange): MirrorTool['policy'] | null {
  if (change.kind !== 'tool-policy') return null;
  const connector = connectors.find(item => item.id === change.id);
  return connector?.tools.find(item => item.tool === change.tool)?.policy ?? null;
}

/** What his second click says yes to, or null when the change needs none. */
export function brainConfirmWords(connectors: BrainConnector[], change: BrainConnectorChange): string | null {
  if (!brainConnectorWidens(change, policyNow(connectors, change))) return null;
  switch (change.kind) {
    case 'add':
      return `Add ${change.name} to Ava? Its tools stay off until you choose them.`;
    case 'enabled':
      return 'Turn it on? Its tools run again as you chose them.';
    case 'tool-policy':
      return change.policy === 'read'
        ? `Let ${change.tool} run without asking? Ava uses it without your yes each time.`
        : `Turn ${change.tool} on? Ava asks you before each use.`;
    default:
      return 'Give Ava this access?';
  }
}
