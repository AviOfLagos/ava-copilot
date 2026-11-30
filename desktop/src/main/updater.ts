import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { app } from 'electron';
import {
  bundleOf,
  CHECK_EVERY_MS,
  FIRST_CHECK_MS,
  isDownloadUrl,
  manifestProblem,
  manifestSchema,
  pickUpdate,
  RELEASES_URL,
} from './update-rules';
import type { UpdateOffer, UpdateState, UpdateView } from './update-rules';

/**
 * Ava.app's own updates (D8, docs/desktop-app.md §7.10). It asks GitHub for the project's app releases (a plain GET
 * that sends nothing about him), and installs one only on his click: the zip's SHA-256 must match the release's
 * manifest, and the new Ava must be signed with the same certificate as the one running. Ava Brain is not part of it.
 */

const run = promisify(execFile);
const BUNDLE_ID = 'com.nexprove.ava';
const HEADERS = { 'User-Agent': 'Ava-desktop-updater', Accept: 'application/vnd.github+json' };

/** SHA-256 of the certificate a bundle is signed with, or null when it is signed ad hoc or not at all. */
export async function signerOf(bundle: string): Promise<string | null> {
  const dir = await mkdtemp(join(tmpdir(), 'ava-cert-'));
  try {
    await run('/usr/bin/codesign', ['-d', `--extract-certificates=${join(dir, 'cert')}`, bundle]);
    const leaf = join(dir, 'cert0');
    if (!existsSync(leaf)) return null;
    return createHash('sha256')
      .update(await readFile(leaf))
      .digest('hex')
      .toUpperCase();
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function getJson(url: string): Promise<unknown> {
  const response = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}.`);
  return response.json();
}

export class Updater {
  private status: UpdateState = { state: 'idle' };
  private offer: UpdateOffer | null = null;
  private timer: NodeJS.Timeout | null = null;
  private signer: string | null | undefined;
  private auto = true;
  private readonly settingsFile = join(app.getPath('userData'), 'updates.json');

  /** Reads his choice and starts looking by itself, when he lets it. */
  async start(): Promise<void> {
    try {
      const saved = JSON.parse(await readFile(this.settingsFile, 'utf8')) as { auto?: unknown };
      this.auto = saved.auto !== false;
    } catch {
      this.auto = true;
    }
    this.schedule();
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.auto) return;
    const next = this.status.state === 'idle' ? FIRST_CHECK_MS : CHECK_EVERY_MS;
    this.timer = setTimeout(() => void this.check().finally(() => this.schedule()), next);
  }

  private bundle(): string | null {
    return app.isPackaged ? bundleOf(app.getAppPath()) : null;
  }

  private async mySigner(): Promise<string | null> {
    if (this.signer === undefined) {
      const bundle = this.bundle();
      this.signer = bundle ? await signerOf(bundle) : null;
    }
    return this.signer;
  }

  async view(): Promise<UpdateView> {
    const bundle = this.bundle();
    const signer = await this.mySigner();
    const why = !bundle
      ? 'This is Ava run from the source (pnpm start): it updates with git.'
      : !signer
        ? 'This Ava.app was signed only for this Mac (ad hoc), so an update cannot be checked against it. Make it with the signing certificate (pnpm signing:setup) to take updates.'
        : null;
    return { version: app.getVersion(), canUpdate: !why, why, auto: this.auto, status: this.status };
  }

  async setAuto(on: boolean): Promise<UpdateView> {
    this.auto = on;
    await writeFile(this.settingsFile, `${JSON.stringify({ auto: on })}\n`);
    this.schedule();
    return this.view();
  }

  /** Looks for a newer release; installs nothing. */
  async check(): Promise<UpdateView> {
    if (this.status.state === 'checking' || this.status.state === 'installing') return this.view();
    this.status = { state: 'checking' };
    try {
      const offer = pickUpdate(await getJson(RELEASES_URL), app.getVersion(), process.arch);
      this.offer = offer;
      this.status = offer
        ? { state: 'available', version: offer.version, notes: offer.notes, checkedAt: Date.now() }
        : { state: 'current', checkedAt: Date.now() };
    } catch (error) {
      this.status = { state: 'error', message: `Could not look for updates: ${(error as Error).message}` };
    }
    return this.view();
  }

  /** His click: downloads, checks and puts the new Ava in place of this one, then opens it. */
  async install(): Promise<UpdateView> {
    const offer = this.offer;
    const bundle = this.bundle();
    const signer = await this.mySigner();
    if (!offer || this.status.state !== 'available') return this.view();
    if (!bundle || !signer) {
      this.status = { state: 'error', message: (await this.view()).why ?? 'This Ava cannot update itself.' };
      return this.view();
    }
    const step = (text: string) => (this.status = { state: 'installing', version: offer.version, step: text });
    const work = await mkdtemp(join(tmpdir(), 'ava-update-'));
    let incoming: string | null = null;
    try {
      step('Reading the release');
      const manifest = manifestSchema.parse(await getJson(offer.manifestUrl));
      const problem = manifestProblem(manifest, offer, process.arch);
      if (problem) throw new Error(problem);
      if (manifest.signer !== signer) throw new Error('The release is signed with another certificate than this Ava.');

      step('Downloading');
      if (!isDownloadUrl(offer.zipUrl)) throw new Error('The release’s file is not on GitHub.');
      const response = await fetch(offer.zipUrl, { headers: HEADERS, signal: AbortSignal.timeout(10 * 60_000) });
      if (!response.ok) throw new Error(`GitHub answered ${response.status}.`);
      const zip = Buffer.from(await response.arrayBuffer());
      if (zip.length !== manifest.size) throw new Error('The download is not the size the release says.');
      if (createHash('sha256').update(zip).digest('hex') !== manifest.sha256) {
        throw new Error('The download does not match the release’s checksum.');
      }
      const zipPath = join(work, manifest.file);
      await writeFile(zipPath, zip);

      step('Checking the new Ava');
      const unpacked = join(work, 'app');
      await run('/usr/bin/ditto', ['-x', '-k', zipPath, unpacked]);
      const found = (await readdir(unpacked)).filter(name => name.endsWith('.app'));
      if (found.length !== 1) throw new Error('The release does not hold one Ava.app.');
      const fresh = join(unpacked, found[0]);
      const info = join(fresh, 'Contents/Info.plist');
      const plist = async (key: string) =>
        (await run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', info])).stdout.trim();
      if ((await plist('CFBundleIdentifier')) !== BUNDLE_ID) throw new Error('The release is not Ava.');
      if ((await plist('CFBundleShortVersionString')) !== manifest.version) {
        throw new Error('The release’s Ava is another version than it says.');
      }
      await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', fresh]);
      if ((await signerOf(fresh)) !== signer) throw new Error('The new Ava is signed with another certificate.');

      step('Putting it in place');
      // Moved, not deleted, until the new one is in place: a failure puts the old one back
      const old = join(dirname(bundle), `.Ava.old-${Date.now()}.app`);
      incoming = join(dirname(bundle), `.Ava.new-${Date.now()}.app`);
      await run('/usr/bin/ditto', [fresh, incoming]);
      await rename(bundle, old);
      try {
        await rename(incoming, bundle);
      } catch (error) {
        await rename(old, bundle);
        throw error;
      }
      await rm(old, { recursive: true, force: true });
      await rm(work, { recursive: true, force: true });
      // Quit the usual way (Ava Brain hosted here stops cleanly), then the new Ava opens
      app.relaunch();
      app.quit();
      return this.view();
    } catch (error) {
      this.status = { state: 'error', version: offer.version, message: `Not updated: ${(error as Error).message}` };
      await rm(work, { recursive: true, force: true });
      if (incoming) await rm(incoming, { recursive: true, force: true });
      return this.view();
    }
  }
}
