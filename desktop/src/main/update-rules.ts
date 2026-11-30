import { z } from 'zod';

/**
 * Updates for Ava.app (D8, docs/desktop-app.md §7.10): which release is newer and what it must carry. Plain code, no
 * Electron, so it is tested on its own; updater.ts fetches, checks and installs.
 */

// Releases of the app are tagged ava-app-v<version> on the project's GitHub repository (the extension's are not)
export const RELEASES_URL = 'https://api.github.com/repos/AviOfLagos/ava-copilot/releases?per_page=100';
export const TAG_PREFIX = 'ava-app-v';
export const MANIFEST_NAME = 'latest-mac.json';
// Offered only when listed on GitHub itself; what is installed rests on the checksum and the signature, wherever a
// redirect leads
const DOWNLOAD_HOSTS = ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'];

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
const TEAM = /^[A-Z0-9]{10}$/;
// Ava.app zipped is about 100 MB; anything far larger is not one
export const MAX_ZIP_BYTES = 800 * 1024 * 1024;

/** Who signed a bundle: the certificate's SHA-256, and the Apple team when it is a Developer ID. */
export interface Signer {
  leaf: string;
  team: string | null;
}

/**
 * Whether `candidate` was signed by the one who signed the running Ava: the same certificate, or (for a Developer ID,
 * whose certificate is renewed) the same Apple team. The team is trusted only after codesign checked that Apple
 * issued the certificate (updater.ts).
 */
export function sameSigner(running: Signer, candidate: Signer): boolean {
  if (running.leaf === candidate.leaf) return true;
  return Boolean(running.team && TEAM.test(running.team) && running.team === candidate.team);
}

/** Compares two x.y.z versions: negative when a is older, 0 when the same, positive when newer; null when not one. */
export function compareVersions(a: string, b: string): number | null {
  const left = VERSION.exec(a);
  const right = VERSION.exec(b);
  if (!left || !right) return null;
  for (let index = 1; index <= 3; index += 1) {
    const diff = Number(left[index]) - Number(right[index]);
    if (diff) return diff;
  }
  return 0;
}

const assetSchema = z.object({ name: z.string(), browser_download_url: z.string(), size: z.number() });
const releaseSchema = z.object({
  tag_name: z.string(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  body: z.string().nullable().optional(),
  assets: z.array(assetSchema),
});
export type Release = z.infer<typeof releaseSchema>;

/** What the release script writes beside the zip (scripts/release-mac.mjs). */
export const manifestSchema = z.object({
  version: z.string().regex(VERSION),
  arch: z.enum(['arm64', 'x64']),
  file: z.string().regex(/^Ava-[\d.]+-mac-(arm64|x64)\.zip$/),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().positive().max(MAX_ZIP_BYTES),
  // SHA-256 of the signing certificate, and its Apple team for a Developer ID (a renewed certificate keeps the team)
  signer: z.string().regex(/^[0-9A-F]{64}$/),
  team: z.string().regex(TEAM).nullable().default(null),
});
export type UpdateManifest = z.infer<typeof manifestSchema>;

export function isDownloadUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && DOWNLOAD_HOSTS.includes(parsed.hostname);
  } catch {
    return false;
  }
}

export interface UpdateOffer {
  version: string;
  notes: string;
  manifestUrl: string;
  zipUrl: string;
  zipName: string;
}

/** The newest published app release newer than `current` with a manifest and a zip for this Mac, or null. */
export function pickUpdate(releases: unknown, current: string, arch: string): UpdateOffer | null {
  const parsed = z.array(z.unknown()).safeParse(releases);
  if (!parsed.success) return null;
  let best: UpdateOffer | null = null;
  for (const raw of parsed.data) {
    const release = releaseSchema.safeParse(raw);
    if (!release.success) continue;
    const { tag_name: tag, draft, prerelease, assets, body } = release.data;
    if (draft || prerelease || !tag.startsWith(TAG_PREFIX)) continue;
    const version = tag.slice(TAG_PREFIX.length);
    const newer = compareVersions(version, current);
    if (newer === null || newer <= 0) continue;
    if (best && (compareVersions(version, best.version) ?? 0) <= 0) continue;
    const zipName = `Ava-${version}-mac-${arch}.zip`;
    const manifest = assets.find(asset => asset.name === MANIFEST_NAME);
    const zip = assets.find(asset => asset.name === zipName);
    if (
      !manifest ||
      !zip ||
      !isDownloadUrl(manifest.browser_download_url) ||
      !isDownloadUrl(zip.browser_download_url)
    ) {
      continue;
    }
    best = {
      version,
      notes: (body ?? '').slice(0, 2000),
      manifestUrl: manifest.browser_download_url,
      zipUrl: zip.browser_download_url,
      zipName,
    };
  }
  return best;
}

/** The .app bundle a file inside it belongs to (`/Applications/Ava.app/Contents/Resources/app` → `/Applications/Ava.app`). */
export function bundleOf(path: string): string | null {
  const match = /^(.*?\.app)(\/|$)/.exec(path);
  return match ? match[1] : null;
}

/** Why the manifest does not fit the offer it came with, or null when it does. */
export function manifestProblem(manifest: UpdateManifest, offer: UpdateOffer, arch: string): string | null {
  if (manifest.version !== offer.version) return 'The release’s files are for another version.';
  if (manifest.arch !== arch || manifest.file !== offer.zipName) return 'The release has no Ava for this Mac.';
  return null;
}

export type UpdateState =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'current'; checkedAt: number }
  | { state: 'available'; version: string; notes: string; checkedAt: number }
  | { state: 'installing'; version: string; step: string }
  | { state: 'error'; message: string; version?: string };

export interface UpdateView {
  version: string;
  // Whether this Ava can take updates (signed with a certificate, not ad hoc), and why not
  canUpdate: boolean;
  why: string | null;
  auto: boolean;
  status: UpdateState;
}

// A look a day is plenty; the first comes a minute after Ava opens
export const CHECK_EVERY_MS = 12 * 60 * 60_000;
export const FIRST_CHECK_MS = 60_000;
