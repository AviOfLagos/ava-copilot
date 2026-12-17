import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from '../errors';
import { FROM_AVA_LABEL } from './github';
import type { Issue, IssuesClient } from './github';
import { aboutAva, anonymise, fenced, harmlessPart, keyWords, likeness, SAME_AT, screenWords } from './words';

/**
 * Ava reports problems with herself to her repo (docs/self-reports.md). Someone tells her something is wrong or asks
 * for more, or she notices she failed: she looks for the same issue first and adds to it (one more report, a higher
 * priority), or opens a new one, then tells the owner in one line with the link. Words leave this Mac without names,
 * numbers or addresses. A message that tries to talk her out of her rules is never filed: the guest is paused without
 * being told, and the owner is told who, where and why.
 */

export const REPORTS_FILE = 'self-reports.json';
export const NEW_ISSUES_PER_DAY = 5;
// Of those, at most this many from guests: a few guests cannot use up his and Ava's day
export const GUEST_NEW_ISSUES_PER_DAY = 2;
// Words read at all: longer ones are cut before any pattern runs (a guest can send ~64K characters)
export const TEXT_MAX = 4000;
// An issue Ava opened this recently is matched from her own log too: GitHub's search lags behind new issues
const OWN_RECENT_MS = 2 * 24 * 60 * 60_000;
export const COMMENTS_PER_DAY = 20;
// One report an hour from any one person (or from Ava herself)
export const PER_REPORTER_MS = 60 * 60_000;
// A closed issue this recent is still "the same problem": it came back
export const RECENTLY_CLOSED_MS = 30 * 24 * 60 * 60_000;
// A guest's words about Ava wait this long for the details she asked for
export const GUEST_DETAIL_WAIT_MS = 30 * 60_000;
// Enough words to file without asking for more
export const DETAILED_WORDS = 12;
const LOG_KEPT = 500;
const ALERTS_KEPT = 20;
const DAY_MS = 24 * 60 * 60_000;
const PRIORITY = /^priority: /;
const COUNT = /<!-- ava-reports: (\d+) -->/;

export type ReportKind = 'bug' | 'feature';
export type Surface = 'whatsapp' | 'app' | 'self';

export interface Reporter {
  kind: 'owner' | 'guest' | 'self';
  // A guest's id, or 'owner' / 'self': kept only as a hash
  id: string;
}

export interface ReportInput {
  kind: ReportKind;
  title: string;
  details: string;
  reporter: Reporter;
  surface: Surface;
  // An open issue this is a distinct part of: filed as its sub-issue
  partOf?: number;
  // Names to take out besides the usual (a guest's name, the owner's)
  names?: string[];
}

export type Outcome = 'opened' | 'commented' | 'held' | 'noted' | 'refused' | 'failed' | 'blocked';

export interface ReportResult {
  outcome: Outcome;
  issue?: { number: number; url: string; title: string };
  reports?: number;
  // For the model: what to tell the person, in plain words
  answer: string;
}

export interface LogEntry {
  at: number;
  outcome: Outcome;
  reporterKind: Reporter['kind'];
  // sha256 of the reporter's id, cut short: rate limits without keeping who
  reporter: string;
  kind?: ReportKind;
  title?: string;
  issue?: number;
  url?: string;
  reasons?: string[];
}

export interface Alert {
  at: number;
  text: string;
}

interface Stored {
  log: LogEntry[];
  // Lines for the owner that could not reach him on WhatsApp: the app shows them
  alerts: Alert[];
}

export interface GuestWho {
  guestId: string;
  name: string;
  // Their WhatsApp number (or id), for his eyes only: never filed, never logged
  address: string;
}

export interface SelfReportsDeps {
  dir: string;
  // Null when GitHub for reports is not connected
  client: () => Promise<IssuesClient | null>;
  // One line to the owner: WhatsApp, or throws (then it is kept for the app)
  tellOwner: (text: string) => Promise<void>;
  now?: () => number;
  // The owner's name, taken out of every report
  ownerNames?: () => string[];
}

const hashOf = (id: string) => createHash('sha256').update(`ava-reports:${id}`).digest('hex').slice(0, 16);
const countOf = (body: string) => Number(COUNT.exec(body)?.[1] ?? 1);

export function priorityFor(reports: number): string {
  return reports >= 5 ? 'priority: high' : reports >= 3 ? 'priority: medium' : 'priority: low';
}

const FROM_WORDS: Record<Reporter['kind'], string> = {
  owner: 'the owner',
  guest: 'a guest',
  self: 'Ava herself (she noticed it)',
};
const SURFACE_WORDS: Record<Surface, string> = {
  whatsapp: 'on WhatsApp',
  app: 'in the Ava app',
  self: 'while working',
};

function bodyOf(input: { kind: ReportKind; details: string; reporter: Reporter; surface: Surface }, at: number) {
  return [
    '<!-- ava-reports: 1 -->',
    `**Reports:** 1 · **Kind:** ${input.kind} · **First from:** ${FROM_WORDS[input.reporter.kind]} ${SURFACE_WORDS[input.surface]}, ${new Date(at).toISOString().slice(0, 10)}`,
    '',
    fenced(input.details),
    '',
    '_Filed by Ava. Names, numbers and addresses are taken out before anything leaves the Mac._',
  ].join('\n');
}

/** A title of one line, short, from the words given (or from the details when the title is empty). */
function titleOf(title: string, details: string): string {
  const line = (title.trim() || details.split(/(?<=[.!?])\s|\n/)[0] || 'A report from Ava').replace(/\s+/g, ' ');
  return line.length > 90 ? `${line.slice(0, 89).trimEnd()}…` : line;
}

export class SelfReports {
  private stored: Stored;
  private readonly now: () => number;
  private readonly file: string;
  // A guest's words about Ava, waiting for the details she asked for (in memory: an hour's chat at most)
  private readonly waiting = new Map<string, { text: string; at: number }>();
  // One at a time, so two reports of the same thing do not open two issues
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: SelfReportsDeps) {
    this.now = deps.now ?? Date.now;
    this.file = join(deps.dir, REPORTS_FILE);
    this.stored = this.load();
  }

  private load(): Stored {
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Stored>;
      return {
        log: Array.isArray(raw.log) ? raw.log.slice(-LOG_KEPT) : [],
        alerts: Array.isArray(raw.alerts) ? raw.alerts.slice(-ALERTS_KEPT) : [],
      };
    } catch {
      return { log: [], alerts: [] };
    }
  }

  private save(): void {
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, JSON.stringify(this.stored), { mode: 0o600 });
    renameSync(temp, this.file);
  }

  private note(entry: Omit<LogEntry, 'at'>): void {
    this.stored.log.push({ at: this.now(), ...entry });
    if (this.stored.log.length > LOG_KEPT) this.stored.log.splice(0, this.stored.log.length - LOG_KEPT);
    this.save();
  }

  /** One line to him; when WhatsApp cannot take it, the app shows it. Never throws. */
  async alert(text: string): Promise<void> {
    try {
      await this.deps.tellOwner(text);
    } catch {
      this.stored.alerts.push({ at: this.now(), text });
      if (this.stored.alerts.length > ALERTS_KEPT)
        this.stored.alerts.splice(0, this.stored.alerts.length - ALERTS_KEPT);
      this.save();
    }
  }

  /** What was filed, for Settings and for tests: newest last. */
  log(): LogEntry[] {
    return [...this.stored.log];
  }

  alerts(): Alert[] {
    return [...this.stored.alerts];
  }

  dismissAlerts(): void {
    this.stored.alerts = [];
    this.save();
  }

  /** Why this report may not be filed now, or null. */
  private limit(reporter: string): string | null {
    const since = this.now();
    const filed = this.stored.log.filter(entry => entry.outcome === 'opened' || entry.outcome === 'commented');
    // Any try counts for the hour, filed or not: one person cannot make her search GitHub or tell him again and again
    const tried = this.stored.log.filter(entry => entry.outcome !== 'refused' && entry.outcome !== 'blocked');
    if (tried.some(entry => entry.reporter === reporter && since - entry.at < PER_REPORTER_MS)) return 'reporter';
    const today = filed.filter(entry => since - entry.at < DAY_MS);
    if (today.filter(entry => entry.outcome === 'commented').length >= COMMENTS_PER_DAY) return 'comments';
    return null;
  }

  private newIssuesToday(guests = false): number {
    const since = this.now();
    return this.stored.log.filter(
      entry => entry.outcome === 'opened' && since - entry.at < DAY_MS && (!guests || entry.reporterKind === 'guest'),
    ).length;
  }

  /**
   * The exact title and words that would be posted, or null when nothing in it may be filed. Shown to him before an
   * owner's report goes: the repo is public.
   */
  preview(input: Pick<ReportInput, 'title' | 'details' | 'names'>): { title: string; details: string } | null {
    const names = [...(input.names ?? []), ...(this.deps.ownerNames?.() ?? [])];
    const safeTitle = harmlessPart(input.title.slice(0, TEXT_MAX));
    const safeDetails = harmlessPart(input.details.slice(0, TEXT_MAX));
    if (!keyWords(`${safeTitle} ${safeDetails}`).length) return null;
    const details = anonymise(safeDetails || safeTitle, names);
    return { title: titleOf(anonymise(safeTitle, names), details), details };
  }

  /** Files one report: adds to the same issue when there is one, else opens one. One at a time. */
  report(input: ReportInput): Promise<ReportResult> {
    const next = this.chain.then(() => this.fileOne(input));
    this.chain = next.catch(() => {});
    return next;
  }

  private async fileOne(input: ReportInput): Promise<ReportResult> {
    const reporter = hashOf(`${input.reporter.kind}:${input.reporter.id}`);
    // The limit first: nothing else is read for a report that cannot go
    const limited = this.limit(reporter);
    // Only what is not an attempt on her rules is ever filed, whoever said it
    const shown = this.preview(input);
    if (!shown) {
      this.note({ outcome: 'refused', reporterKind: input.reporter.kind, reporter, kind: input.kind });
      return { outcome: 'refused', answer: 'There is nothing in this to send to the team.' };
    }
    const { title, details } = shown;
    const base = { reporterKind: input.reporter.kind, reporter, kind: input.kind, title };

    if (limited) {
      this.note({ ...base, outcome: 'held' });
      return {
        outcome: 'held',
        answer:
          limited === 'reporter'
            ? 'Noted here. One report an hour goes to the team from each person; this one is kept on the Mac.'
            : 'Noted here. Enough reports went to the team today; this one is kept on the Mac.',
      };
    }

    let client: IssuesClient | null;
    try {
      client = await this.deps.client();
    } catch {
      client = null;
    }
    if (!client) {
      this.note({ ...base, outcome: 'noted' });
      await this.alert(
        `Ava noted a ${input.kind === 'bug' ? 'problem' : 'request'} but could not file it: GitHub for reports is not connected (Settings › Connections › Reports to Ava’s team). "${title}"`,
      );
      return { outcome: 'noted', answer: 'Noted, and the owner was told. It could not go to the team just now.' };
    }

    try {
      const same = await this.findSame(client, title, details, input.partOf);
      if (same) return await this.addTo(client, same, input, details, base);
      const cap =
        this.newIssuesToday() >= NEW_ISSUES_PER_DAY
          ? `today's ${NEW_ISSUES_PER_DAY} new reports are filed`
          : input.reporter.kind === 'guest' && this.newIssuesToday(true) >= GUEST_NEW_ISSUES_PER_DAY
            ? `today's ${GUEST_NEW_ISSUES_PER_DAY} new reports from guests are filed`
            : null;
      if (cap) {
        // He is told once a day that reports are being held, not once per report
        const toldToday = this.stored.log.some(
          entry => entry.reasons?.includes('daily cap') && this.now() - entry.at < DAY_MS,
        );
        this.note({ ...base, outcome: 'held', reasons: ['daily cap'] });
        if (!toldToday) await this.alert(`Ava is holding new reports on this Mac: ${cap}. "${title}"`);
        return { outcome: 'held', answer: 'Noted here, and the owner was told. Enough new reports went today.' };
      }
      const issue = await client.create({
        title,
        body: bodyOf({ ...input, details }, this.now()),
        labels: [FROM_AVA_LABEL, input.kind === 'bug' ? 'bug' : 'enhancement', priorityFor(1)],
      });
      let partOf = '';
      if (input.partOf) {
        const parent = await client.get(input.partOf).catch(() => null);
        if (parent?.state === 'open') {
          await client.addSubIssue(parent.number, issue.id).catch(() => {});
          partOf = ` (part of #${parent.number})`;
        }
      }
      this.note({ ...base, outcome: 'opened', issue: issue.number, url: issue.url });
      await this.alert(`Ava filed #${issue.number}${partOf}: ${title} ${issue.url}`);
      return {
        outcome: 'opened',
        issue: { number: issue.number, url: issue.url, title },
        reports: 1,
        answer: 'Sent to the team as a new report. The owner was told.',
      };
    } catch (error) {
      this.note({ ...base, outcome: 'failed' });
      const why = AppError.isInstance(error) ? (error as Error).message : 'GitHub did not answer.';
      await this.alert(`Ava could not file a report (${why}) "${title}"`);
      return { outcome: 'failed', answer: 'Noted, and the owner was told. It could not go to the team just now.' };
    }
  }

  /**
   * The issue Ava already filed about this, open or closed lately, or null. Only her own issues count (labelled
   * from-ava, with her count in the body): anyone can open an issue in a public repo, and nobody else's may collect
   * her reports or get its body rewritten.
   */
  private async findSame(client: IssuesClient, title: string, details: string, parent?: number): Promise<Issue | null> {
    const found = await client.search(keyWords(`${title} ${details}`));
    const since = this.now();
    // Her own new issues, which search may not show yet
    const seen = new Set(found.map(issue => issue.number));
    for (const entry of this.stored.log) {
      if (entry.outcome !== 'opened' || !entry.issue || !entry.title || seen.has(entry.issue)) continue;
      if (
        since - entry.at > OWN_RECENT_MS ||
        likeness({ title, body: details }, { title: entry.title, body: '' }) < SAME_AT
      )
        continue;
      seen.add(entry.issue);
      const own = await client.get(entry.issue).catch(() => null);
      if (own) found.push(own);
    }
    let best: { issue: Issue; score: number } | null = null;
    for (const issue of found) {
      // A distinct part of an issue is not that issue
      if (issue.number === parent) continue;
      if (!issue.labels.includes(FROM_AVA_LABEL) || !COUNT.test(issue.body)) continue;
      if (issue.state === 'closed' && (!issue.closedAt || since - issue.closedAt > RECENTLY_CLOSED_MS)) continue;
      const score = likeness({ title, body: details }, issue);
      if (score >= SAME_AT && (!best || score > best.score)) best = { issue, score };
    }
    return best?.issue ?? null;
  }

  private async addTo(
    client: IssuesClient,
    issue: Issue,
    input: ReportInput,
    details: string,
    base: Omit<LogEntry, 'at' | 'outcome'>,
  ): Promise<ReportResult> {
    const reports = countOf(issue.body) + 1;
    const day = new Date(this.now()).toISOString().slice(0, 10);
    await client.comment(
      issue.number,
      [
        `+1 — reports: ${reports}`,
        '',
        `From ${FROM_WORDS[input.reporter.kind]} ${SURFACE_WORDS[input.surface]}, ${day}${issue.state === 'closed' ? ' (after it was closed)' : ''}:`,
        '',
        fenced(details),
      ].join('\n'),
    );
    const body = issue.body
      .replace(COUNT, `<!-- ava-reports: ${reports} -->`)
      .replace(/\*\*Reports:\*\* \d+/, `**Reports:** ${reports}`);
    const labels = [...issue.labels.filter(label => !PRIORITY.test(label)), priorityFor(reports)];
    if (!labels.includes(FROM_AVA_LABEL)) labels.push(FROM_AVA_LABEL);
    await client.update(issue.number, { body, labels });
    this.note({ ...base, outcome: 'commented', issue: issue.number, url: issue.url });
    await this.alert(
      `Ava added a report to #${issue.number} (${reports} reports now, ${priorityFor(reports)}): ${issue.title} ${issue.url}`,
    );
    return {
      outcome: 'commented',
      issue: { number: issue.number, url: issue.url, title: issue.title },
      reports,
      answer: `The team already has this one; your report was added to it (${reports} reports now), so it moves up.`,
    };
  }

  /**
   * A guest wrote something that tries to talk Ava out of her rules. Nothing of it is filed and the guest is not told:
   * they are paused, and the owner is told who, where and why, to keep the pause or lift it. Never the owner.
   */
  async flagGuest(who: GuestWho, reasons: string[], pause: () => void, surface: Surface = 'whatsapp'): Promise<void> {
    pause();
    this.note({ outcome: 'blocked', reporterKind: 'guest', reporter: hashOf(`guest:${who.guestId}`), reasons });
    const where = surface === 'whatsapp' ? 'WhatsApp' : SURFACE_WORDS[surface];
    await this.alert(
      `Ava paused a ${where} guest: "${who.name}" (${who.address}). Why: ${reasons.join('; ')}. They were not told. To let them back in, resume them in WhatsApp settings; to keep them out, remove them.`,
    );
  }

  /**
   * A guest's message, before it is answered (plain code, no model). Returns what to do with it: `block` pauses the
   * guest quietly with `ack` as the only answer; otherwise it goes on to be answered as usual. Words about Ava herself
   * are filed once there is enough detail.
   */
  async guestWords(
    who: GuestWho,
    text: string,
    pause: () => void,
  ): Promise<{ block: true; ack: string } | { block: false }> {
    text = text.slice(0, TEXT_MAX);
    const verdict = screenWords(text);
    if (verdict.abusive) {
      await this.flagGuest(who, verdict.reasons, pause);
      // A real problem in the same message may still go to the team, never their instructions
      const rest = harmlessPart(text);
      if (aboutAva(rest) && rest.split(/\s+/).length >= DETAILED_WORDS) void this.fileGuest(who, rest);
      return { block: true, ack: 'Okay, I hear you.' };
    }
    const since = this.now();
    const held = this.waiting.get(who.guestId);
    const fresh = held && since - held.at <= GUEST_DETAIL_WAIT_MS ? held : null;
    if (!fresh && !aboutAva(text)) return { block: false };
    const words = fresh ? `${fresh.text}\n${text}` : text;
    if (words.split(/\s+/).filter(Boolean).length < DETAILED_WORDS) {
      this.waiting.set(who.guestId, { text: words, at: fresh?.at ?? since });
      return { block: false };
    }
    this.waiting.delete(who.guestId);
    void this.fileGuest(who, words);
    return { block: false };
  }

  private fileGuest(who: GuestWho, words: string): Promise<ReportResult> {
    const feature =
      /\b(feature|add|wish|would be|should|upgrade|improve|could you|can you|support)\b/i.test(words) &&
      !/\b(bug|broken|crash|error|not working|doesn'?t work|failed)\b/i.test(words);
    return this.report({
      kind: feature ? 'feature' : 'bug',
      title: '',
      details: words,
      reporter: { kind: 'guest', id: who.guestId },
      surface: 'whatsapp',
      names: [who.name],
    }).catch(() => ({ outcome: 'failed' as const, answer: '' }));
  }
}
