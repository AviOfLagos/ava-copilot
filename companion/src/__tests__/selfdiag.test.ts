import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionHealth, DiagnosticEntry, DiagnosticFinding } from '@protocol';
import {
  findConnectionProblems,
  findStuckProblems,
  findVoiceProblems,
  START_FAILING_MIN,
} from '../diagnostics/findings';
import {
  BOOK_FILE,
  FindingsBook,
  issueBody,
  REPEAT_MIN,
  SEEN_EVERY_MS,
  SelfDiagnosis,
  SELF_REPORT_LABEL,
} from '../diagnostics/selfdiag';
import { VoiceTrace } from '../diagnostics/voice-trace';
import type { VoiceLine } from '../diagnostics/voice-trace';
import type { Issue, IssuesClient } from '../reports/github';
import { Speech } from '../voice/speak';

const NOW = 1_800_000_000_000;
const HOUR = 60 * 60_000;
// Words that stand for what he said, typed or read: none may ever reach a prompt, an issue or the book's file
const SECRET = 'PRIVATE-WORDS-quarterly-numbers-for-dana';
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;

/** The voice lag measured on an M3 (#192): speech made at 0.25–0.84 times real time; one sentence took 26 s. */
const laggyVoice = (at: number): VoiceLine[] => [
  { at, chars: 120, workMs: 26_000, audioMs: 6_500, outcome: 'done' },
  { at, chars: 80, workMs: 7_000, audioMs: 4_000, outcome: 'done' },
  { at, chars: 60, workMs: 5_000, audioMs: 3_500, outcome: 'done' },
  { at, chars: 90, workMs: 8_000, audioMs: 5_200, outcome: 'done' },
  { at, chars: 40, workMs: 3_000, audioMs: 2_500, outcome: 'done' },
];

const health = (over: Partial<ConnectionHealth>): ConnectionHealth => ({
  id: 'whatsapp',
  name: 'WhatsApp',
  state: 'ok',
  line: 'Working.',
  fix: null,
  fixLabel: null,
  okAt: NOW - HOUR,
  ...over,
});

const entry = (over: Partial<DiagnosticEntry>): DiagnosticEntry => ({
  kind: 'start_failed',
  name: 'Connectors',
  detail: null,
  count: 1,
  firstAt: NOW - HOUR,
  lastAt: NOW - 60_000,
  ...over,
});

describe('rules for every area, no model (#192)', () => {
  it('finds a voice slower than speech, and one that keeps failing', () => {
    const slow = findVoiceProblems(laggyVoice(NOW - 60_000), NOW);
    expect(slow.map(item => item.id)).toEqual(['voice-slow']);
    expect(slow[0].evidence).toMatch(/speed 0\.\d\d/);
    expect(slow[0].evidence).toContain('26 s');
    // A quick voice, or too few sentences, is no finding
    expect(
      findVoiceProblems(
        Array.from({ length: 6 }, () => ({ at: NOW, chars: 50, workMs: 500, audioMs: 3000, outcome: 'done' as const })),
        NOW,
      ),
    ).toEqual([]);
    expect(findVoiceProblems(laggyVoice(NOW).slice(0, 4), NOW)).toEqual([]);
    const failing = findVoiceProblems(
      Array.from({ length: 3 }, () => ({
        at: NOW,
        chars: 50,
        workMs: 30_000,
        audioMs: 0,
        outcome: 'timeout' as const,
      })),
      NOW,
    );
    expect(failing.map(item => item.id)).toEqual(['voice-failing']);
  });

  it('finds a connection that worked and stopped, and a part that keeps failing to start', () => {
    const found = findConnectionProblems(
      {
        at: NOW - 60_000,
        items: [
          health({ state: 'attention', line: SECRET }),
          // Never worked: not a drop
          health({ id: 'docker', name: 'Docker', state: 'attention', okAt: null }),
          health({ id: 'calendar', name: 'Calendar' }),
        ],
      },
      [entry({ count: START_FAILING_MIN }), entry({ kind: 'tools_cut', name: SECRET, count: 9 })],
      NOW,
    );
    expect(found.map(item => item.id)).toEqual(['connection-down-whatsapp', 'start-failing-connectors']);
    expect(JSON.stringify(found)).not.toContain(SECRET);
    expect(findConnectionProblems(null, [entry({ count: 1 })], NOW)).toEqual([]);
  });

  it('finds a stuck run without naming it', () => {
    const found = findStuckProblems(
      [entry({ kind: 'job_stuck', name: 'job_secret_id', firstAt: NOW - 45 * 60_000 })],
      NOW,
    );
    expect(found.map(item => item.id)).toEqual(['runs-stuck']);
    expect(found[0].evidence).toContain('45 min');
    expect(JSON.stringify(found)).not.toContain('job_secret_id');
    expect(findStuckProblems([], NOW)).toEqual([]);
  });

  it('keeps a voice trace of sizes and times, never the words', async () => {
    const trace = new VoiceTrace();
    const speech = new Speech({
      models: { isInstalled: async () => true, dir: '/nowhere' } as never,
      render: async () => new Float32Array(24_000).fill(0.1),
      trace: line => trace.record(line),
    });
    await speech.speak(`Hello ${SECRET}.`, 'af_heart', 1);
    const [line] = trace.list();
    expect(line).toMatchObject({ outcome: 'done', audioMs: 1000, chars: `Hello ${SECRET}.`.length });
    expect(JSON.stringify(trace.list())).not.toContain(SECRET);
    expect(JSON.stringify(trace.list())).not.toContain('Hello');
  });
});

/** A stand-in for GitHub's issues: what Ava sent is kept to be read. */
function stubIssues(found: Issue[] = []) {
  const created: { title: string; body: string; labels: string[] }[] = [];
  const comments: { number: number; body: string }[] = [];
  const client: IssuesClient = {
    search: vi.fn(async () => found),
    get: vi.fn(async number => ({ ...(found[0] ?? issue(number)), number })),
    create: vi.fn(async input => {
      created.push(input);
      return issue(200 + created.length, input.title);
    }),
    comment: vi.fn(async (number, body) => {
      comments.push({ number, body });
    }),
    update: vi.fn(async () => undefined),
    addSubIssue: vi.fn(async () => undefined),
  };
  return { client, created, comments };
}

const issue = (number: number, title = 'x', over: Partial<Issue> = {}): Issue => ({
  number,
  id: number * 10,
  title,
  body: '',
  state: 'open',
  closedAt: null,
  labels: ['from-ava', SELF_REPORT_LABEL],
  url: `https://github.com/AviOfLagos/ava-copilot/issues/${number}`,
  ...over,
});

describe('the loop: count, explain on his click, file once (#192)', () => {
  let dir: string;
  let now: number;
  let lines: VoiceLine[];
  let ring: DiagnosticEntry[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ava-selfdiag-'));
    now = NOW;
    lines = [];
    ring = [entry({ kind: 'tools_cut', name: SECRET, detail: SECRET, count: 40 })];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const make = (client: IssuesClient | null, answer = 'Likely cause: the machine is busy.') => {
    const complete = vi.fn(async () => answer);
    const self = new SelfDiagnosis({
      book: new FindingsBook({ dataDir: dir }),
      findings: (): DiagnosticFinding[] => [
        ...findVoiceProblems(lines, now),
        ...findConnectionProblems({ at: now, items: [health({ line: SECRET })] }, ring, now),
      ],
      client: async () => client,
      model: { complete },
      version: '0.0.0-test',
      log,
      now: () => now,
    });
    return { self, complete };
  };

  // The voice lag comes back hour after hour
  const lagFor = async (self: SelfDiagnosis, hours: number) => {
    for (let hour = 0; hour < hours; hour++) {
      lines = laggyVoice(now - 60_000);
      await self.tick();
      now += SEEN_EVERY_MS;
    }
  };

  it('files a reproduction of the voice lag once, in the owner build, and never again', async () => {
    const github = stubIssues();
    const { self, complete } = make(github.client);
    await lagFor(self, REPEAT_MIN - 1);
    expect(github.created).toHaveLength(0);
    await lagFor(self, 5);
    expect(github.created).toHaveLength(1);
    expect(github.created[0].title).toBe('[self-report:voice-slow] Her voice makes speech slower than it plays');
    expect(github.created[0].labels).toEqual(['from-ava', SELF_REPORT_LABEL, 'bug']);
    expect(complete).not.toHaveBeenCalled();

    // Ava Brain starts again with the same book: still one issue
    const again = make(github.client);
    await lagFor(again.self, 5);
    expect(github.created).toHaveLength(1);

    const [state] = again.self.state();
    expect(state).toMatchObject({ id: 'voice-slow', seen: REPEAT_MIN + 9, issue: { number: 201, state: 'open' } });
    expect(again.self.review()).toEqual([
      expect.objectContaining({
        id: 'voice-slow',
        thisWeek: REPEAT_MIN + 9,
        issue: expect.objectContaining({ number: 201 }),
      }),
    ]);
  });

  it('finds the issue already filed when the book is lost, instead of filing a second', async () => {
    const github = stubIssues([issue(77, '[self-report:voice-slow] Her voice makes speech slower than it plays')]);
    const { self } = make(github.client);
    await lagFor(self, REPEAT_MIN);
    expect(github.created).toHaveLength(0);
    expect(self.state()[0].issue).toMatchObject({ number: 77 });
  });

  it('does not take another finding’s issue, or one closed long ago', async () => {
    const github = stubIssues([
      issue(5, '[self-report:voice-slower] something else'),
      issue(6, '[self-report:voice-slow] old', { state: 'closed', closedAt: NOW - 90 * 24 * HOUR }),
    ]);
    const { self } = make(github.client);
    await lagFor(self, REPEAT_MIN);
    expect(github.created).toHaveLength(1);
  });

  it('files nothing without Ava’s token: he opens the pre-filled page himself', async () => {
    const { self } = make(null);
    await lagFor(self, 6);
    expect(await self.filesItself()).toBe(false);
    expect(self.state()[0]).toMatchObject({ seen: 6, issue: null });
  });

  it('asks his model only on his click, only about a finding that repeats, from the report alone', async () => {
    const github = stubIssues();
    const { self, complete } = make(
      github.client,
      'Likely cause: CPU load. Write to jane.doe@example.com or use ghp_abcdefghijklmnopqrstuvwxyz0123456789 to test.',
    );
    await lagFor(self, 1);
    await expect(self.analyse('voice-slow')).rejects.toThrow(/3 times/);
    expect(complete).not.toHaveBeenCalled();
    await lagFor(self, REPEAT_MIN);
    const state = await self.analyse('voice-slow');
    expect(complete).toHaveBeenCalledTimes(1);

    // What the model was shown: counts and codes, none of his words
    const prompt = JSON.stringify((complete.mock.calls[0] as unknown[])[0]);
    expect(prompt).toContain('voice-slow');
    expect(prompt).not.toContain(SECRET);
    expect(prompt).not.toContain('Hello');

    // Its answer is kept and filed scrubbed: no address, no key
    expect(state.analysis?.text).toContain('CPU load');
    for (const text of [state.analysis!.text, ...github.comments.map(item => item.body)]) {
      expect(text).not.toContain('jane.doe@example.com');
      expect(text).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789');
    }
    expect(github.comments).toHaveLength(1);
  });

  it('never puts his words in an issue, a prompt or the book’s file', async () => {
    const github = stubIssues();
    ring = [
      entry({ kind: 'tools_cut', name: SECRET, detail: SECRET, count: 40 }),
      entry({ kind: 'start_failed', name: 'MCP servers', detail: SECRET, count: 5 }),
    ];
    const { self, complete } = make(github.client);
    await lagFor(self, REPEAT_MIN + 1);
    await self.analyse('voice-slow');
    expect(github.created.length).toBeGreaterThanOrEqual(2);
    const sent = JSON.stringify([github.created, github.comments, complete.mock.calls]);
    const kept = readFileSync(join(dir, BOOK_FILE), 'utf8');
    for (const text of [sent, kept]) {
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain('PRIVATE');
    }
  });

  it('writes the issue body from the book entry only', () => {
    const body = issueBody(
      {
        finding: { id: 'voice-slow', title: 'T', evidence: 'E', fix: 'F' },
        firstAt: NOW,
        lastAt: NOW + HOUR,
        seen: 4,
        sightings: [],
        analysis: { text: 'A guess', at: NOW },
        issue: null,
      },
      '1.2.3',
    );
    expect(body).toContain('**What was measured:** E');
    expect(body).toContain('**Seen:** 4 times');
    expect(body).toContain('A guess');
    expect(body).toContain('<!-- self-report: voice-slow -->');
  });
});
