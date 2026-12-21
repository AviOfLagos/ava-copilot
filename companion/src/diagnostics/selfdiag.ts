import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FINDING_REPEAT_MIN } from '@protocol';
import type { DiagnosticFinding, FindingReviewItem, FindingState } from '@protocol';
import { fail } from '../errors';
import type { Logger } from '../log';
import { FROM_AVA_LABEL } from '../reports/github';
import type { IssuesClient } from '../reports/github';
import { anonymise, fenced } from '../reports/words';

/**
 * Self-diagnosis, the loop (#192). The rules (findings.ts) say what is slow, stuck or failing now; this keeps how often
 * each finding was seen (the findings book, `findings-book.json` beside ava.db), lets his own model explain one that
 * keeps coming back when he asks, and files it as a GitHub issue labelled `self-report`, once per finding id.
 *
 * Nothing here holds anything said, typed or read: a finding is made by code from counts, times and codes, and the
 * model is shown only that. Its answer is scrubbed like any self-report before it is kept or filed.
 */

export const BOOK_FILE = 'findings-book.json';
// A finding is seen at most once an hour; this many sightings is "keeps coming back"
export const SEEN_EVERY_MS = 60 * 60_000;
// How often Ava Brain runs the rules and files
export const DIAGNOSE_EVERY_MS = 15 * 60_000;
export const REPEAT_MIN = FINDING_REPEAT_MIN;
export const SELF_REPORT_LABEL = 'self-report';
// A filed issue's state is read again at most once a day
const STATE_EVERY_MS = 24 * 60 * 60_000;
// An issue closed this recently is still the same problem: no second one
const RECENTLY_CLOSED_MS = 30 * 24 * 60 * 60_000;
const WEEK_MS = 7 * 24 * 60 * 60_000;
const SIGHTINGS_KEPT = 200;
const BOOK_MAX = 100;
// New issues one tick may open: a bad day files a few, not a flood
export const FILE_PER_TICK = 2;
export const ANALYSIS_MAX = 1500;

export interface BookEntry {
  finding: DiagnosticFinding;
  firstAt: number;
  lastAt: number;
  seen: number;
  // When it was seen, newest first (for the weekly count)
  sightings: number[];
  analysis: { text: string; at: number } | null;
  issue: { number: number; url: string; at: number; state: 'open' | 'closed'; checkedAt: number } | null;
}

const marker = (id: string) => `[self-report:${id}]`;

/** The issue's title: the finding id first, so the same problem is found by its title, never filed twice. */
export const issueTitle = (finding: DiagnosticFinding) => `${marker(finding.id)} ${finding.title}`.slice(0, 200);

const day = (at: number) => new Date(at).toISOString().slice(0, 10);

/**
 * The issue body for one finding: what was measured, what Ava suggests, how often, and his model's reading when he
 * asked for one. Made only from the book entry, which holds no words of his. Pure.
 */
export function issueBody(entry: BookEntry, version: string): string {
  const lines = [
    `Found by Ava's own diagnostics (Ava Brain ${version}). Counts, times and codes only; nothing said, typed or read is included.`,
    '',
    `**What was measured:** ${entry.finding.evidence}`,
    '',
    `**What Ava suggests:** ${entry.finding.fix}`,
    '',
    `**Seen:** ${entry.seen} times, from ${day(entry.firstAt)} to ${day(entry.lastAt)}.`,
  ];
  if (entry.analysis) {
    lines.push(
      '',
      "**His model's reading of the report** (a guess to check, not a measurement):",
      fenced(entry.analysis.text),
    );
  }
  lines.push('', `<!-- self-report: ${entry.finding.id} -->`);
  return lines.join('\n');
}

/** What his model is asked: the findings as the book has them, nothing else. Pure. */
export function analysisPrompt(entry: BookEntry, others: readonly BookEntry[]): { system: string; user: string } {
  const line = (item: BookEntry) =>
    `- [${item.finding.id}] ${item.finding.title}. Measured: ${item.finding.evidence} Seen ${item.seen} times since ${day(item.firstAt)}.`;
  return {
    system: [
      'You help diagnose a desktop AI assistant (Ava: an Electron app with a local Node service, Ava Brain).',
      'You are given a diagnostics report made by code from counts, times and error codes. It contains no user content.',
      'Answer in under 150 words, plain text, three short parts: Likely cause. What to measure next. A fix to try.',
      'Do not ask for logs or user content. Say when the report cannot settle it.',
    ].join(' '),
    user: [
      'The finding to explain:',
      line(entry),
      '',
      'Other findings at the same time:',
      ...(others.length ? others.map(line) : ['- none']),
    ].join('\n'),
  };
}

/** His model's answer, as it may be kept and filed: people, keys and links taken out, cut short. */
export function scrubAnalysis(text: string): string {
  return anonymise(text.replace(/\s+\n/g, '\n').trim()).slice(0, ANALYSIS_MAX);
}

/** The findings book: kept in a file (0600), written whole. */
export class FindingsBook {
  private entries = new Map<string, BookEntry>();

  constructor(private readonly deps: { dataDir: string; log?: Logger }) {
    this.entries = this.read();
  }

  private file(): string {
    return join(this.deps.dataDir, BOOK_FILE);
  }

  private read(): Map<string, BookEntry> {
    try {
      const raw = JSON.parse(readFileSync(this.file(), 'utf8')) as { entries?: unknown };
      const out = new Map<string, BookEntry>();
      for (const item of Array.isArray(raw.entries) ? raw.entries : []) {
        const entry = item as BookEntry;
        if (!entry?.finding || typeof entry.finding.id !== 'string' || !Number.isInteger(entry.seen)) continue;
        out.set(entry.finding.id, {
          ...entry,
          sightings: Array.isArray(entry.sightings) ? entry.sightings.filter(Number.isFinite) : [],
          analysis: entry.analysis ?? null,
          issue: entry.issue ?? null,
        });
      }
      return out;
    } catch {
      return new Map();
    }
  }

  private save(): void {
    const tmp = `${this.file()}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify({ entries: [...this.entries.values()] }), { mode: 0o600 });
      renameSync(tmp, this.file());
    } catch (error) {
      this.deps.log?.warn('The findings book was not saved', { error: (error as Error).message });
    }
  }

  get(id: string): BookEntry | null {
    return this.entries.get(id) ?? null;
  }

  list(): BookEntry[] {
    return [...this.entries.values()].sort((a, b) => b.lastAt - a.lastAt);
  }

  /** Counts the findings true now: one sighting each an hour at most. */
  observe(findings: readonly DiagnosticFinding[], now: number): void {
    let changed = false;
    for (const finding of findings) {
      const before = this.entries.get(finding.id);
      if (before && now - before.lastAt < SEEN_EVERY_MS) continue;
      this.entries.set(finding.id, {
        finding,
        firstAt: before?.firstAt ?? now,
        lastAt: now,
        seen: (before?.seen ?? 0) + 1,
        sightings: [now, ...(before?.sightings ?? [])].slice(0, SIGHTINGS_KEPT),
        analysis: before?.analysis ?? null,
        issue: before?.issue ?? null,
      });
      changed = true;
    }
    if (this.entries.size > BOOK_MAX) {
      for (const entry of this.list().slice(BOOK_MAX)) this.entries.delete(entry.finding.id);
      changed = true;
    }
    if (changed) this.save();
  }

  update(id: string, change: Partial<Pick<BookEntry, 'analysis' | 'issue'>>): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.set(id, { ...entry, ...change });
    this.save();
  }
}

export interface SelfDiagnosisDeps {
  book: FindingsBook;
  // The findings the rules give now
  findings: () => DiagnosticFinding[];
  // Ava's own GitHub token connected (the owner's build): she files without asking. Null: he opens a pre-filled page
  client: () => Promise<IssuesClient | null>;
  model: { complete(prompt: { system: string; user: string }, signal?: AbortSignal): Promise<string> };
  version: string;
  log: Logger;
  now: () => number;
}

export class SelfDiagnosis {
  private ticking: Promise<void> | null = null;

  constructor(private readonly deps: SelfDiagnosisDeps) {}

  /** The findings now, with what the book knows of each. */
  state(): FindingState[] {
    return this.deps.findings().map(finding => this.stateOf(finding));
  }

  private stateOf(finding: DiagnosticFinding): FindingState {
    const entry = this.deps.book.get(finding.id);
    return {
      ...finding,
      seen: entry?.seen ?? 0,
      firstAt: entry?.firstAt ?? null,
      analysis: entry?.analysis ?? null,
      issue: entry?.issue ? { number: entry.issue.number, url: entry.issue.url, state: entry.issue.state } : null,
    };
  }

  /** The weekly review: every filed finding, how often it fired in the last seven days, most first. */
  review(): FindingReviewItem[] {
    const now = this.deps.now();
    return this.deps.book
      .list()
      .filter(entry => entry.issue)
      .map(entry => ({
        id: entry.finding.id,
        title: entry.finding.title,
        thisWeek: entry.sightings.filter(at => now - at <= WEEK_MS).length,
        seen: entry.seen,
        lastAt: entry.lastAt,
        issue: { number: entry.issue!.number, url: entry.issue!.url, state: entry.issue!.state },
      }))
      .sort((a, b) => b.thisWeek - a.thisWeek || b.lastAt - a.lastAt);
  }

  /** Whether Ava files herself here (her token is connected). */
  async filesItself(): Promise<boolean> {
    return Boolean(await this.deps.client().catch(() => null));
  }

  /** One pass: count what is true now, file what keeps coming back (owner build), read filed issues' state. */
  tick(): Promise<void> {
    this.ticking ??= this.tickNow()
      .catch(error => this.deps.log.warn('Self-diagnosis did not finish', { error: (error as Error).message }))
      .finally(() => {
        this.ticking = null;
      });
    return this.ticking;
  }

  private async tickNow(): Promise<void> {
    const now = this.deps.now();
    this.deps.book.observe(this.deps.findings(), now);
    const client = await this.deps.client();
    if (!client) return;
    let opened = 0;
    for (const entry of this.deps.book.list()) {
      if (entry.issue || entry.seen < REPEAT_MIN) continue;
      if (opened >= FILE_PER_TICK) break;
      if (await this.file(client, entry)) opened++;
    }
    for (const entry of this.deps.book.list()) {
      if (!entry.issue || now - entry.issue.checkedAt < STATE_EVERY_MS) continue;
      const issue = await client.get(entry.issue.number).catch(() => undefined);
      if (issue === undefined) continue;
      this.deps.book.update(entry.finding.id, {
        issue: { ...entry.issue, state: issue?.state ?? 'closed', checkedAt: now },
      });
    }
  }

  /** Files one finding, or finds the issue already filed for it. True when a new issue was opened. */
  private async file(client: IssuesClient, entry: BookEntry): Promise<boolean> {
    const now = this.deps.now();
    const id = entry.finding.id;
    // GitHub search, filtered to the exact title marker: words alone match other findings
    const words = [SELF_REPORT_LABEL, ...id.split('-')];
    const same = (await client.search(words)).find(
      issue =>
        issue.title.startsWith(marker(id)) &&
        issue.labels.includes(SELF_REPORT_LABEL) &&
        (issue.state === 'open' || (issue.closedAt !== null && now - issue.closedAt <= RECENTLY_CLOSED_MS)),
    );
    if (same) {
      this.deps.book.update(id, {
        issue: { number: same.number, url: same.url, at: now, state: same.state, checkedAt: now },
      });
      return false;
    }
    const issue = await client.create({
      title: issueTitle(entry.finding),
      body: issueBody(entry, this.deps.version),
      labels: [FROM_AVA_LABEL, SELF_REPORT_LABEL, 'bug'],
    });
    this.deps.book.update(id, {
      issue: { number: issue.number, url: issue.url, at: now, state: 'open', checkedAt: now },
    });
    this.deps.log.info('Self-diagnosis filed an issue', { finding: id, issue: issue.number });
    return true;
  }

  /**
   * His model reads the report for a finding that keeps coming back, on his click. The answer is kept with the
   * finding, and added to its issue when Ava filed one.
   */
  async analyse(id: string, signal?: AbortSignal): Promise<FindingState> {
    const finding = this.deps.findings().find(item => item.id === id);
    const entry = this.deps.book.get(id);
    if (!entry) fail('not_found', 'Ava has not seen that finding.');
    if (entry.seen < REPEAT_MIN)
      fail('invalid', `Ava asks your model only about something seen ${REPEAT_MIN} times or more.`);
    const others = this.deps.book.list().filter(item => item !== entry && this.deps.now() - item.lastAt <= WEEK_MS);
    const answer = await this.deps.model.complete(analysisPrompt(entry, others.slice(0, 10)), signal);
    const text = scrubAnalysis(answer);
    if (!text) fail('unavailable', 'Your model gave no answer.');
    const analysis = { text, at: this.deps.now() };
    this.deps.book.update(id, { analysis });
    const filed = this.deps.book.get(id)?.issue;
    if (filed?.state === 'open') {
      const client = await this.deps.client().catch(() => null);
      await client
        ?.comment(filed.number, `His model's reading of the report (a guess to check):\n${fenced(text)}`)
        .catch(error =>
          this.deps.log.warn('The reading was not added to the issue', { error: (error as Error).message }),
        );
    }
    return this.stateOf(finding ?? entry.finding);
  }
}
