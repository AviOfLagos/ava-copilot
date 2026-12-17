import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { KeyStore } from '../workflows/keys';
import { fail } from '../errors';

/**
 * A connector's token or sign-in (docs/desktop-app.md §7.12), kept in ava.db encrypted with AES-256-GCM under one
 * random key that lives in the macOS Keychain ("Avi Brain", account `connector-secrets-key`). The row alone is useless.
 * Never logged, never sent to the window or the extension.
 */

export const SECRETS_KEY_REF = 'connector-secrets-key';

const secretSchema = z.object({
  token: z.string().optional(),
  oauth: z
    .object({
      client: z.record(z.string(), z.unknown()).optional(),
      tokens: z.record(z.string(), z.unknown()).optional(),
      verifier: z.string().optional(),
    })
    .optional(),
});
export type ConnectorSecret = z.infer<typeof secretSchema>;

export class ConnectorSecrets {
  private key: Promise<Buffer> | null = null;

  constructor(private readonly deps: { keys: KeyStore; persist: boolean }) {}

  private fileKey(): Promise<Buffer> {
    this.key ??= (async () => {
      // get() throws when the Keychain cannot be read: only a key that is really not there is made anew
      const known = await this.deps.keys.get(SECRETS_KEY_REF);
      if (known && /^[A-Za-z0-9_-]{43}$/.test(known)) return Buffer.from(known, 'base64url');
      // A key that is there but not one of ours is never replaced: every sign-in sealed with it would be lost
      if (known) fail('unavailable', 'The Keychain holds a connector key Ava cannot use. Nothing was changed.');
      const fresh = randomBytes(32);
      await this.deps.keys.set(SECRETS_KEY_REF, fresh.toString('base64url'), this.deps.persist);
      return fresh;
    })().catch(error => {
      this.key = null;
      throw error;
    });
    return this.key;
  }

  async seal(secret: ConnectorSecret): Promise<string> {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', await this.fileKey(), iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(secret), 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join(
      '.',
    );
  }

  /**
   * The secret, or an empty one when there is none or it cannot be opened (a lost Keychain key: sign in again).
   * Throws when the Keychain cannot be read just now: an empty secret then would be sealed over his sign-in.
   */
  async open(sealed: string | null): Promise<ConnectorSecret> {
    if (!sealed) return {};
    const [version, iv, tag, data] = sealed.split('.');
    if (version !== 'v1' || !iv || !tag || !data) return {};
    const key = await this.fileKey();
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      const text = Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
      return secretSchema.parse(JSON.parse(text));
    } catch {
      return {};
    }
  }
}
