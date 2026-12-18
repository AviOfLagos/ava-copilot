import { brainConnectorWidens } from '@protocol';
import type {
  BrainConnector,
  BrainConnectorCall,
  BrainConnectorChange,
  BrainConnectorTool,
  MirrorTool,
} from '@protocol';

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
  header: 'A key I paste, in a header I name',
  oauth: 'Sign in with the service (opens your browser)',
};

// A program on this Mac takes its key in a variable, or none
export const STDIO_AUTH_WORDS: Record<'none' | 'token', string> = {
  none: 'None',
  token: 'A key I paste (given to it in a variable)',
};

export const CALL_WORDS: Record<BrainConnectorCall['outcome'], string> = {
  ok: 'Done',
  error: 'Failed',
  timeout: 'No answer in time',
  refused: 'Not allowed',
  denied: 'You said no',
};

/** One line of the call log: when, which tool, how it ended, how long it took. */
export function callLine(call: BrainConnectorCall, now: number = Date.now()): string {
  const ago = Math.max(0, Math.round((now - call.at) / 60_000));
  const when = ago < 1 ? 'just now' : ago < 60 ? `${ago} min ago` : `${Math.round(ago / 60)} h ago`;
  const took = call.ms < 1000 ? `${Math.round(call.ms)} ms` : `${(call.ms / 1000).toFixed(1)} s`;
  return [when, call.tool, CALL_WORDS[call.outcome], took, call.error].filter(Boolean).join(' · ');
}

/** Why a tool always asks first, for the line under it, or null when he may let it run alone. */
export function asksWhy(tool: BrainConnectorTool): string | null {
  if (!tool.destructive) return null;
  return tool.why.length ? `Always asks first: ${tool.why.join(' ')}` : 'Always asks first.';
}

/** Whether the "Always allow" choice is open for this tool. */
export const canRunAlone = (tool: BrainConnectorTool) => !tool.destructive;

/** Arguments typed one per line, as the program gets them. */
export function argsOf(text: string): string[] {
  return text
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
}

export function brainConnectorHint(connector: BrainConnector): string {
  const parts = [BRAIN_STATUS_WORDS[connector.status], connector.host];
  if (connector.slug) parts.push(`tools named ${connector.slug}__…`);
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
  if ((connector.authKind === 'token' || connector.authKind === 'header') && connector.status === 'needs_auth') {
    return 'token';
  }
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
      return change.transport === 'stdio'
        ? `Run ${change.command?.command ?? 'this program'} on this Mac for ${change.name}? It runs inside Ava’s file fence, and its tools stay off until you choose them.`
        : `Add ${change.name} to Ava? Its tools stay off until you choose them.`;
    case 'enabled':
      return 'Turn it on? Its tools run again as you chose them.';
    case 'edit':
      return 'Point it at this new place? Its key and tool choices are forgotten, and you set them again.';
    case 'tool-confirm':
      return `Stop always asking before ${change.tool}? It then runs as you chose for it.`;
    case 'tool-policy':
      return change.policy === 'read'
        ? `Let ${change.tool} run without asking? Ava uses it without your yes each time.`
        : `Turn ${change.tool} on? Ava asks you before each use.`;
    default:
      return 'Give Ava this access?';
  }
}
