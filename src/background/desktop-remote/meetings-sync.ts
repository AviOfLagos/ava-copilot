import {
  BRAIN_MEETINGS_MAX,
  BRAIN_MEETINGS_PART_BYTES,
  BRAIN_MEETINGS_PART_MAX,
  BRAIN_MEETING_TRANSCRIPT_MAX,
} from '@src/shared/lib/protocol/companion';
import type {
  BrainMeeting,
  BrainMeetingsChangesReply,
  BrainMeetingsChangesRequest,
} from '@src/shared/lib/protocol/companion';
import type { MeetingRecord, TaskStatus, TranscriptSegment } from '@extension/storage';
import { toAppError } from '@extension/shared';
import { idsHash } from './brain-import';

/**
 * His meeting notes sent to Ava Brain on the paired tick, for the Ava window to read and search (docs/desktop-port.md
 * §3, wave 2 "meetings"). Only finished meetings go (recording stays in the browser), and only once he imported his
 * data into Ava Brain (D7d): before that Ava Brain answers `imported: false` and nothing is sent.
 *
 * A meeting record has no updatedAt, so what was sent is remembered as a fingerprint per meeting: a meeting whose
 * note, title, workspace or tasks' statuses changed since is sent again. When the set of meetings changed, every id
 * goes with the next part, so a deleted meeting leaves Ava Brain too. Parts stay under BRAIN_MEETINGS_PART_BYTES.
 */

export const MEETINGS_SYNC_MS = 30_000;
// Parts sent in one tick, so a large first catch-up does not hold the tick
const PARTS_PER_TICK = 4;

export interface MeetingsSyncState {
  // What each meeting looked like when it was sent: its fingerprint. Mirrors what Ava Brain holds.
  sent: Record<string, string>;
  // The ids Ava Brain was last told about, as a hash
  keepHash: string | null;
  // Meetings Ava Brain refused as they were (their fingerprint): not sent again until they change, so one never
  // holds up the others
  refused?: Record<string, string>;
}

export const DEFAULT_MEETINGS_SYNC: MeetingsSyncState = { sent: {}, keepHash: null, refused: {} };

export interface MeetingsSyncDeps {
  getState: () => Promise<MeetingsSyncState>;
  setState: (state: MeetingsSyncState) => Promise<unknown>;
  // Every meeting (any status, any order); only finished ones are sent
  meetings: () => Promise<MeetingRecord[]>;
  // The board's status of these tasks (a task no longer there is left out)
  taskStatuses: (ids: string[]) => Promise<Map<string, TaskStatus>>;
  segments: (meetingId: string) => Promise<TranscriptSegment[]>;
  workspaceNames: () => Promise<Map<string, string>>;
  send: (change: BrainMeetingsChangesRequest) => Promise<BrainMeetingsChangesReply>;
  now: () => number;
}

const cut = (text: string | null | undefined, max: number) => {
  const value = text ?? '';
  return value.length > max ? value.slice(0, max) : value;
};
const lines = (values: readonly string[] | undefined, max = 200) =>
  (values ?? []).slice(0, max).map(value => cut(value, 2000));
const names = (values: readonly string[] | undefined, max = 200) =>
  (values ?? []).slice(0, max).map(value => cut(value, 200));

/** The newest finished meetings, as many as Ava Brain keeps, newest first. */
export function finishedMeetings(meetings: readonly MeetingRecord[]): MeetingRecord[] {
  return meetings
    .filter(meeting => meeting.status === 'done' || meeting.status === 'failed')
    .sort((a, b) => b.startedAt - a.startedAt || (a.id < b.id ? -1 : 1))
    .slice(0, BRAIN_MEETINGS_MAX);
}

/** The task-board ids a meeting made: its note's action items and the tasks said on the call. */
export function taskIdsOf(meeting: MeetingRecord): string[] {
  return [
    ...(meeting.note?.actionItems ?? []).map(item => item.taskId),
    ...(meeting.callTasks?.tasks ?? []).map(entry => entry.taskId),
  ].filter((id): id is string => Boolean(id));
}

/** "[1:05:03]" or "[12:05]", seconds from the start, as the extension's transcript shows it. */
export function stamp(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `[${h}:${String(m).padStart(2, '0')}:${s}]` : `[${m}:${s}]`;
}

/** The transcript as lines "[12:05] Ada: words", in time order. */
export function transcriptText(segments: readonly TranscriptSegment[]): string {
  return [...segments]
    .sort((a, b) => a.tStart - b.tStart || a.chunkIndex - b.chunkIndex)
    .map(segment => `${stamp(segment.tStart)} ${segment.speaker ? `${segment.speaker}: ` : ''}${segment.text.trim()}`)
    .join('\n');
}

const statusOf = (statuses: Map<string, TaskStatus>, id: string | undefined) =>
  id ? (statuses.get(id) ?? null) : null;

/** A short hash of a text (FNV-1a), for a fingerprint. */
function hash(text: string): string {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 0x01000193) >>> 0;
  }
  return `${text.length}:${value.toString(16)}`;
}

/** What a meeting looks like, as far as Ava Brain's copy goes; it changes when anything sent would. */
export function fingerprint(
  meeting: MeetingRecord,
  statuses: Map<string, TaskStatus>,
  workspaces: Map<string, string>,
): string {
  return hash(
    JSON.stringify([
      meeting.title,
      meeting.platform,
      meeting.url,
      meeting.startedAt,
      meeting.endedAt,
      meeting.status,
      meeting.source,
      meeting.topic ?? null,
      meeting.workspaceId ? (workspaces.get(meeting.workspaceId) ?? null) : null,
      meeting.note,
      meeting.rollingSummary,
      meeting.error,
      meeting.chunksDone,
      (meeting.callTasks?.tasks ?? []).map(entry => [entry.ownerName, entry.said, entry.added]),
      taskIdsOf(meeting).map(id => statuses.get(id) ?? null),
    ]),
  );
}

/** A finished meeting as Ava Brain keeps it: the note, the tasks it made, and the transcript cut to its limit. */
export function brainMeeting(
  meeting: MeetingRecord,
  segments: readonly TranscriptSegment[],
  statuses: Map<string, TaskStatus>,
  workspaces: Map<string, string>,
): BrainMeeting {
  const note = meeting.note;
  const transcript = transcriptText(segments);
  return {
    id: cut(meeting.id, 200),
    title: cut(meeting.title || note?.title || 'Meeting', 300),
    platform: cut(meeting.platform, 60),
    url: cut(meeting.url, 2000),
    startedAt: meeting.startedAt,
    endedAt: meeting.endedAt,
    status: meeting.status === 'failed' ? 'failed' : 'done',
    source: meeting.source,
    workspace: meeting.workspaceId ? cut(workspaces.get(meeting.workspaceId) ?? null, 200) || null : null,
    workspaceId: meeting.workspaceId ? cut(meeting.workspaceId, 80) : null,
    topic: meeting.topic ? cut(meeting.topic, 500) : null,
    tldr: lines(note?.tldr),
    summary: cut(meeting.rollingSummary, 4000),
    decisions: lines(note?.decisions),
    openQuestions: lines(note?.openQuestions),
    participants: names(note?.participants),
    actions: (note?.actionItems ?? []).slice(0, 200).map(item => ({
      owner: cut(item.owner, 200),
      task: cut(item.task, 2000),
      due: item.due ? cut(item.due, 100) : null,
      status: statusOf(statuses, item.taskId),
    })),
    callTasks: (meeting.callTasks?.tasks ?? []).slice(0, 200).map(entry => ({
      owner: entry.ownerName ? cut(entry.ownerName, 200) : null,
      said: cut([entry.said, ...entry.added].join(' '), 2000),
      status: statusOf(statuses, entry.taskId),
    })),
    followUps: (note?.personUpdates ?? []).slice(0, 100).map(update => ({
      name: cut(update.name, 200),
      did: lines(update.did),
      doing: lines(update.doing),
      next: lines(update.next),
      by: update.by ? cut(update.by, 100) : null,
      blockers: lines(update.blockers),
    })),
    error: meeting.error ? cut(meeting.error, 500) : null,
    transcript: cut(transcript, BRAIN_MEETING_TRANSCRIPT_MAX),
    transcriptChars: transcript.length,
  };
}

const encoder = new TextEncoder();

export class MeetingsSync {
  private lastAt = 0;
  private running: Promise<void> | null = null;

  constructor(private readonly deps: MeetingsSyncDeps) {}

  /** One round, at most every MEETINGS_SYNC_MS (`force`: now). Throws when Ava Brain did not answer. */
  tick(force = false): Promise<void> {
    if (this.running) return this.running;
    if (!force && this.deps.now() - this.lastAt < MEETINGS_SYNC_MS) return Promise.resolve();
    this.running = this.round().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async round(): Promise<void> {
    const { deps } = this;
    let state = { ...DEFAULT_MEETINGS_SYNC, ...(await deps.getState()) };
    // Asks first, with nothing: whether he imported, and how many Ava Brain holds (it also says the browser is here)
    const probe = await deps.send({ meetings: [], keep: null });
    this.lastAt = deps.now();
    if (!probe.imported) {
      // Never imported, or a new or reset Ava Brain: nothing goes until his click
      if (Object.keys(state.sent).length || state.keepHash) await deps.setState({ ...DEFAULT_MEETINGS_SYNC });
      return;
    }
    // Ava Brain lost what it had (a new data folder, a restore): everything goes again
    if (probe.count !== Object.keys(state.sent).length) state = { ...DEFAULT_MEETINGS_SYNC };
    const meetings = finishedMeetings(await deps.meetings());
    const statuses = await deps.taskStatuses([...new Set(meetings.flatMap(taskIdsOf))]);
    const workspaces = await deps.workspaceNames();
    const ids = meetings.map(meeting => meeting.id);
    const keepHash = idsHash(ids);
    let keep: string[] | null = keepHash === state.keepHash ? null : ids;
    const todo = meetings
      .map(meeting => ({ meeting, print: fingerprint(meeting, statuses, workspaces) }))
      .filter(
        entry => state.sent[entry.meeting.id] !== entry.print && state.refused?.[entry.meeting.id] !== entry.print,
      );
    let next = 0;
    for (let parts = 0; parts < PARTS_PER_TICK; parts += 1) {
      const part: BrainMeeting[] = [];
      const prints: Record<string, string> = {};
      let bytes = 0;
      while (next < todo.length && part.length < BRAIN_MEETINGS_PART_MAX) {
        const { meeting, print } = todo[next];
        const item = brainMeeting(meeting, await deps.segments(meeting.id), statuses, workspaces);
        const size = encoder.encode(JSON.stringify(item)).length + 1;
        if (part.length && bytes + size > BRAIN_MEETINGS_PART_BYTES) break;
        part.push(item);
        prints[meeting.id] = print;
        bytes += size;
        next += 1;
      }
      if (!part.length && !keep) break;
      const refused: Record<string, string> = {};
      try {
        await deps.send({ meetings: part, keep });
      } catch (error) {
        if (toAppError(error).kind !== 'invalid' || !part.length) throw error;
        // Ava Brain refused the part: the ids alone, then each meeting on its own, and the ones refused are set aside
        if (keep) await deps.send({ meetings: [], keep });
        for (const item of part) {
          try {
            await deps.send({ meetings: [item], keep: null });
          } catch (single) {
            if (toAppError(single).kind !== 'invalid') throw single;
            refused[item.id] = prints[item.id];
            delete prints[item.id];
          }
        }
      }
      let sent = { ...state.sent, ...prints };
      if (keep) {
        const kept = new Set(keep);
        sent = Object.fromEntries(Object.entries(sent).filter(([id]) => kept.has(id)));
      }
      const live = new Set(ids);
      const stillRefused = Object.fromEntries(
        Object.entries({ ...state.refused, ...refused }).filter(([id]) => live.has(id) && !(id in prints)),
      );
      state = { sent, keepHash: keep ? keepHash : state.keepHash, refused: stillRefused };
      keep = null;
      await deps.setState(state);
    }
    // More to send: the next tick goes on at once
    if (next < todo.length) this.lastAt = 0;
  }
}
