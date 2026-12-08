import { describe, expect, it } from 'vitest';
import { securityKeychain } from '../backup/secrets';
import { ConnectorSecrets } from '../connectors/secrets';
import { createKeyStore, KEYCHAIN_NOT_FOUND } from '../workflows/keys';
import type { KeyStore } from '../workflows/keys';
import { fakeRunner } from './helpers';

// A Keychain that cannot be read just now (locked at login, a timeout) is not a Keychain without the key. Treating
// it as one made a fresh key replace his, so every connector sign-in he had could never be opened again.

const LOCKED = 36; // errSecInteractionNotAllowed: the Keychain is locked or cannot ask

describe('Keychain reads', () => {
  it('the key store says "no key" only when the item is not there', async () => {
    const missing = createKeyStore({ run: fakeRunner(() => ({ code: KEYCHAIN_NOT_FOUND })), isMac: true });
    expect(await missing.get('connector-secrets-key')).toBeNull();
    const locked = createKeyStore({ run: fakeRunner(() => ({ code: LOCKED })), isMac: true });
    await expect(locked.get('connector-secrets-key')).rejects.toThrow(/Keychain did not answer/);
  });

  it('the backup Keychain says "no key" only when the item is not there', async () => {
    const missing = securityKeychain({ run: fakeRunner(() => ({ code: KEYCHAIN_NOT_FOUND })), isMac: true });
    expect(await missing.get('backup-key')).toBeNull();
    const locked = securityKeychain({ run: fakeRunner(() => ({ code: LOCKED })), isMac: true });
    await expect(locked.get('backup-key')).rejects.toThrow(/Keychain did not answer/);
  });
});

describe('connector sign-ins across a Keychain hiccup', () => {
  // A Keychain that holds keys, and can be made to fail reads for a while
  const flakyKeys = () => {
    const values = new Map<string, string>();
    let failing = false;
    const keys: KeyStore & { fail(on: boolean): void; values: Map<string, string> } = {
      values,
      fail: on => {
        failing = on;
      },
      async set(ref, key) {
        values.set(ref, key);
      },
      async get(ref) {
        if (failing) throw new Error('The Keychain did not answer. Try again in a moment.');
        return values.get(ref) ?? null;
      },
      async delete(ref) {
        values.delete(ref);
      },
    };
    return keys;
  };

  it('keeps his key and his sign-in when a read fails, and opens it once the Keychain answers', async () => {
    const keys = flakyKeys();
    const sealed = await new ConnectorSecrets({ keys, persist: true }).seal({ token: 'his-token' });
    const kept = keys.values.get('connector-secrets-key');

    // A new start (an update), while the Keychain does not answer
    const restarted = new ConnectorSecrets({ keys, persist: true });
    keys.fail(true);
    await expect(restarted.open(sealed)).rejects.toThrow(/Keychain/);
    await expect(restarted.seal({ token: 'other' })).rejects.toThrow(/Keychain/);
    expect(keys.values.get('connector-secrets-key')).toBe(kept);

    keys.fail(false);
    expect(await restarted.open(sealed)).toEqual({ token: 'his-token' });
    expect(keys.values.get('connector-secrets-key')).toBe(kept);
  });

  it('makes a key only when there is none', async () => {
    const keys = flakyKeys();
    await new ConnectorSecrets({ keys, persist: true }).seal({ token: 't' });
    expect(keys.values.get('connector-secrets-key')).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});
