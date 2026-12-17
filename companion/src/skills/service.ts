import type { DesktopSkillPreviewReply, SkillCandidateWire, SkillsChange, SkillsMirror } from '@protocol';
import { skillCandidateWireSchema } from '@protocol';
import { fail } from '../errors';
import type { MirrorStore } from '../workflows-view/mirror-store';
import { fetchSkill } from '../../../src/background/skills/fetch';
import type { Fetcher, FetchedSkill } from '../../../src/background/skills/fetch';
import {
  candidateFromFiles,
  lineDiff,
  outsideUrls,
  skillRedFlags,
  skillReviewText,
  stripInvisible,
  unzipSkillFiles,
} from '../../../src/storage/lib/skills/external';
import type { SkillCandidate, SkillSourceFile } from '../../../src/storage/lib/skills/external';
import { findSimilarSkill, mergeContentHash, mergeSkill } from '../../../src/storage/lib/skills/similar';

/**
 * Skills from Ava Brain and the app (docs/skills.md). Skills live in the browser extension; here a skill is read (from
 * pasted text, his files or a link), checked (red flags, links to other sites) and compared with his own (one skill
 * per job), then queued for the browser with his click. The reading and merging code is the extension's own, so both
 * sides always agree on what a skill says and on its hash.
 */

export type SkillPreview = Extract<DesktopSkillPreviewReply, { type: 'skill' }>;
export type SkillSimilar = NonNullable<SkillPreview['similar']>;
type Item = { name: string; url: string };

// A diff line longer than this, or more lines than this, is not shown, so no update is offered
const DIFF_LINE_MAX = 3990;
const DIFF_LINES_MAX = 4000;
// The most a skill link's answer may hold, read as it streams (a host cannot fill the Mac's memory)
const RESPONSE_MAX_BYTES = 6_000_000;

/** A fetch that follows a few redirects itself, each one checked by the public-only fetch it wraps. */
export function followRedirects(base: typeof fetch, hops = 3): Fetcher {
  return async (url, init) => {
    let current = url;
    for (let hop = 0; ; hop++) {
      const response = await base(current, { ...init, redirect: 'manual' });
      const location = response.headers.get('location');
      if (response.status < 300 || response.status >= 400 || !location || hop >= hops) return capped(response);
      current = new URL(location, current).href;
    }
  };
}

/** The response with its body cut off by an error past RESPONSE_MAX_BYTES, counted as it streams. */
function capped(response: Response): Response {
  if (!response.body) return response;
  let seen = 0;
  const limit = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > RESPONSE_MAX_BYTES) controller.error(new Error('The link holds too much to be a skill.'));
      else controller.enqueue(chunk);
    },
  });
  return new Response(response.body.pipeThrough(limit), {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

/** A candidate as the wire carries it (the protocol checks sizes; a skill past them is refused here plainly). */
export function toWire(candidate: SkillCandidate): SkillCandidateWire {
  const parsed = skillCandidateWireSchema.safeParse({
    name: candidate.name,
    description: candidate.description,
    urls: candidate.urls,
    keywords: candidate.keywords,
    body: candidate.body,
    references: candidate.references,
    dropped: candidate.dropped,
    origin: { url: candidate.origin.url, kind: candidate.origin.kind },
    sha256: candidate.sha256,
  });
  if (!parsed.success) fail('invalid', 'This skill is too large to add: a skill is a page of tips, not a manual.');
  return parsed.data;
}

export class SkillsService {
  constructor(
    private readonly deps: {
      store: MirrorStore<SkillsMirror, SkillsChange>;
      fetch: Fetcher;
      now: () => number;
    },
  ) {}

  /** His skills as the browser last sent them (none when it never did). */
  skills(): SkillsMirror['skills'] {
    return this.deps.store.mirror()?.mirror.skills ?? [];
  }

  /** What a link holds: one skill, or the names of the skills in it. */
  async fromLink(url: string, name = '', signal?: AbortSignal): Promise<FetchedSkill> {
    const fetched = await fetchSkill(url, this.deps.fetch, signal);
    if (fetched.type === 'skill' || !name.trim()) return fetched;
    const wanted = name.trim().toLowerCase();
    const item = fetched.items.find(entry => entry.name.toLowerCase() === wanted);
    if (!item) fail('not_found', `There is no skill called "${name}" there.`);
    return fetchSkill(item.url, this.deps.fetch, signal);
  }

  /** A skill from text he pasted: a SKILL.md, or plain Markdown with a name in its frontmatter. */
  async fromText(text: string): Promise<SkillCandidate> {
    return asInvalid(() => candidateFromFiles([{ path: 'SKILL.md', text }], { url: 'pasted text', kind: 'paste' }));
  }

  /** A skill from files he chose (a folder's files, a .md, or a zip): only Markdown is kept. */
  async fromFiles(files: SkillSourceFile[], zip?: string): Promise<SkillCandidate> {
    let all = files;
    if (zip) {
      const bytes = Uint8Array.from(Buffer.from(zip, 'base64'));
      all = asInvalidSync(() => unzipSkillFiles(bytes));
    }
    const first = all.find(file => file.text !== undefined)?.path ?? files[0]?.path ?? 'skill';
    const top = first.includes('/') ? first.slice(0, first.indexOf('/')) : first;
    return asInvalid(() => candidateFromFiles(all, { url: top, kind: zip ? 'zip' : 'file' }));
  }

  /**
   * Everything he needs before adding it: what it says (the wire copy), what to look at twice, and his skill that
   * does something similar, with what an update would change. A similar skill whose text the app does not have
   * whole (cut to fit, or with extra files) is still named, but not merged here.
   */
  async analyze(candidate: SkillCandidate): Promise<SkillPreview> {
    const wire = toWire(candidate);
    const flags = skillRedFlags(candidate, candidate.origin.url);
    const outside = outsideUrls(
      [candidate.description, candidate.body, ...candidate.references.map(item => item.body)].join('\n'),
      candidate.urls,
      candidate.origin.url,
    ).slice(0, 20);
    return { ok: true, type: 'skill', candidate: wire, flags, outside, similar: await this.similar(candidate) };
  }

  async similar(candidate: SkillCandidate): Promise<SkillSimilar | null> {
    const skills = this.skills();
    const match = findSimilarSkill(
      candidate,
      skills.map(skill => ({ ...skill, source: skill.source })),
    );
    if (!match) return null;
    const existing = skills.find(skill => skill.id === match.id)!;
    // The browser merges into the real skill: one the app sees cut, with files, or with hidden text is not merged here
    const whole = !existing.truncated && existing.references === 0 && !/⟨U\+[0-9A-F]{4,}⟩/.test(existing.body);
    if (!whole) return null;
    const own = {
      name: existing.name,
      description: existing.description,
      urls: existing.urls,
      keywords: existing.keywords,
      body: existing.body,
    };
    let merged: ReturnType<typeof mergeSkill>['skill'];
    let changed: boolean;
    try {
      ({ skill: merged, changed } = mergeSkill(own, { ...candidate, references: [] }));
    } catch {
      // Together they would be too long: it can only be added as its own skill
      return null;
    }
    const lines = lineDiff(skillReviewText(own), skillReviewText({ ...merged, references: [] }));
    // He approves only what he can read whole: a diff too long to show is not offered as an update
    if (lines.length > DIFF_LINES_MAX || lines.some(line => line.text.length > DIFF_LINE_MAX)) return null;
    const diff = lines.map(line => ({ op: line.op, text: line.text }));
    return {
      id: existing.id,
      name: existing.name,
      score: match.score,
      reasons: match.reasons,
      base: existing.updatedAt,
      changed,
      sha256: await mergeContentHash(merged),
      diff,
    };
  }

  /** "Add a skill" in the app: a skill, or the list a link holds. */
  async preview(
    request:
      | { from: 'text'; text: string }
      | { from: 'url'; url: string; name: string }
      | { from: 'files'; files: SkillSourceFile[]; zip?: string },
    signal?: AbortSignal,
  ): Promise<DesktopSkillPreviewReply> {
    if (request.from === 'url') {
      const fetched = await this.fromLink(request.url, request.name, signal);
      if (fetched.type === 'collection') {
        return { ok: true, type: 'collection', items: fetched.items.slice(0, 100) as Item[] };
      }
      return this.analyze(fetched.candidate);
    }
    const candidate =
      request.from === 'text' ? await this.fromText(request.text) : await this.fromFiles(request.files, request.zip);
    return this.analyze(candidate);
  }

  /**
   * Queues what he clicked: a new skill, or the update of his similar one. The candidate is checked again here (its
   * hash, and that the update is the one shown), and the browser checks both once more before it saves.
   */
  queueAdd(candidate: SkillCandidateWire, update?: { id: string; base: number; sha256: string }): { id: string } {
    const change: SkillsChange = update
      ? { kind: 'merge', id: update.id, base: update.base, candidate, sha256: update.sha256 }
      : { kind: 'add', id: '', candidate };
    return { id: this.deps.store.queue(change, this.deps.now()).id };
  }
}

/** A skill that does not read as one says why, as a plain "invalid" the window shows. */
async function asInvalid<T>(make: () => Promise<T>): Promise<T> {
  try {
    return await make();
  } catch (error) {
    fail('invalid', stripInvisible(error instanceof Error ? error.message : String(error)).slice(0, 300));
  }
}

function asInvalidSync<T>(make: () => T): T {
  try {
    return make();
  } catch (error) {
    fail('invalid', stripInvisible(error instanceof Error ? error.message : String(error)).slice(0, 300));
  }
}
