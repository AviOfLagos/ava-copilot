import type { ConnectorSecret } from './secrets';

/**
 * A connector's key never reaches the model, the window or a log, even when a server echoes it back in an answer or
 * an error. Every value of the secret long enough to be one is replaced wherever it appears.
 */

const MIN = 6;

export function secretValues(secret: ConnectorSecret): string[] {
  const out = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === 'string' && value.length >= MIN) out.add(value);
  };
  add(secret.token);
  const tokens = secret.oauth?.tokens ?? {};
  add(tokens.access_token);
  add(tokens.refresh_token);
  add(tokens.id_token);
  const client = secret.oauth?.client ?? {};
  add(client.client_secret);
  add(secret.oauth?.verifier);
  // Longest first, so a value that holds another is replaced whole
  return [...out].sort((a, b) => b.length - a.length);
}

export function hideSecrets(text: string, values: string[]): string {
  let out = text;
  for (const value of values) {
    if (out.includes(value)) out = out.split(value).join('[hidden]');
    // Also as a server might show it: base64 (a Basic header) and URL-encoded
    for (const form of [Buffer.from(value).toString('base64'), encodeURIComponent(value)]) {
      if (form !== value && form.length >= MIN && out.includes(form)) out = out.split(form).join('[hidden]');
    }
  }
  return out;
}
