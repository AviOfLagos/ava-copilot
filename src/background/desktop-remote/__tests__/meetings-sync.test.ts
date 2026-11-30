import { describe, expect, it } from 'vitest';
import {
  BRAIN_MEETING_TRANSCRIPT_MAX,
  brainMeetingSchema,
  brainMeetingsChangesRequestSchema,
} from '@src/shared/lib/protocol/companion';
import type { BrainMeeting, BrainMeetingsChangesRequest } from '@src/shared/lib/protocol/companion';
import { AppError } from '@extension/shared';
import { newMeeting } from '@extension/storage/lib/meetings/meetings';
import type { MeetingRecord, TaskStatus, TranscriptSegment } from '@extension/storage';
import {
  DEFAULT_MEETINGS_SYNC,
  MEETINGS_SYNC_MS,
  MeetingsSync,
  brainMeeting,
  finishedMeetings,
  stamp,
  transcriptText,
} from '../meetings-sync';
import type { MeetingsSyncState } from '../meetings-sync';

// Made-up meetings and names only: the repo is public
const meeting = (id: string, startedAt: number, fields: Partial<MeetingRecord> = {}): MeetingRecord =>
  newMeeting({
    id,
    title: `Call ${id}`,
    platform: 'meet',
    startedAt,
    endedAt: startedAt + 60_000,
    status: 'done',
    ...fields,
  });

const segment = (meetingId: string, tStart: number, speaker: string, text: string): TranscriptSegment => ({
  id: `${meetingId}-${tStart}`,
  meetingId,
  tStart,
  tEnd: tStart + 5,
  speaker,
  text,
  chunkIndex: 0,
});

function setup(options: { imported?: boolean } = {}) {
  let clock = 1_000_000;
  let state: MeetingsSyncState = { ...DEFAULT_MEETINGS_SYNC };
  const brain = { imported: options.imported ?? true, held: new Map<string, BrainMeeting>() };
  const records: MeetingRecord[] = [];
  const segments: TranscriptSegment[] = [];
  const statuses = new Map<string, TaskStatus>();
  const sent: BrainMeetingsChangesRequest[] = [];
  const sync = new MeetingsSync({
    getState: async () => state,
    setState: async next => {
      state = next;
    },
    meetings: async () => records,
    taskStatuses: async ids => new Map(ids.filter(id => statuses.has(id)).map(id => [id, statuses.get(id)!])),
    segments: async id => segments.filter(item => item.meetingId === id),
    workspaceNames: async () => new Map([['ws1', 'Launch']]),
    // Ava Brain as its route behaves: nothing kept before an import, a part written over, `keep` drops the rest
    send: async change => {
      brainMeetingsChangesRequestSchema.parse(change);
      if (change.meetings.some(item => item.title === 'refuse me')) {
        throw new AppError('invalid', 'The request is not valid.');
      }
      if (!brain.imported) {
        brain.held.clear();
        return { ok: true, imported: false, count: 0 };
      }
      if (change.meetings.length || change.keep) sent.push(change);
      for (const item of change.meetings) brain.held.set(item.id, item);
      if (change.keep) for (const id of [...brain.held.keys()]) if (!change.keep.includes(id)) brain.held.delete(id);
      return { ok: true, imported: true, count: brain.held.size };
    },
    now: () => clock,
  });
  const later = () => (clock += MEETINGS_SYNC_MS);
  return { sync, brain, records, segments, statuses, sent, later, state: () => state };
}

describe('meetings sent to Ava Brain', () => {
  it('sends nothing before he imported his data, then every finished meeting, newest first', async () => {
    const { sync, brain, records, sent, later, state } = setup({ imported: false });
    records.push(meeting('m1', 10), meeting('m2', 30), meeting('rec', 40, { status: 'recording' }));
    await sync.tick();
    expect(sent).toEqual([]);
    expect(state()).toEqual(DEFAULT_MEETINGS_SYNC);
    brain.imported = true;
    later();
    await sync.tick();
    expect(sent).toHaveLength(1);
    expect(sent[0].meetings.map(item => item.id)).toEqual(['m2', 'm1']);
    expect(sent[0].keep).toEqual(['m2', 'm1']);
    expect([...brain.held.keys()].sort()).toEqual(['m1', 'm2']);
  });

  it('sends again only what changed, a task’s status included, and the ids when one was deleted', async () => {
    const { sync, brain, records, statuses, sent, later } = setup();
    records.push(
      meeting('m1', 10, {
        note: {
          title: 'Plan',
          tldr: ['Agreed the plan.'],
          decisions: [],
          actionItems: [{ owner: 'Ada', task: 'Write the brief', due: null, taskId: 't1' }],
          openQuestions: [],
          participants: ['Ada'],
        },
      }),
      meeting('m2', 20),
    );
    statuses.set('t1', 'open');
    await sync.tick();
    later();
    await sync.tick();
    // Nothing changed: nothing sent
    expect(sent).toHaveLength(1);
    statuses.set('t1', 'done');
    later();
    await sync.tick();
    expect(sent[1]).toMatchObject({ keep: null });
    expect(sent[1].meetings.map(item => item.id)).toEqual(['m1']);
    expect(brain.held.get('m1')?.actions[0]).toMatchObject({ task: 'Write the brief', status: 'done' });
    records.splice(1, 1);
    later();
    await sync.tick();
    expect(sent[2]).toEqual({ meetings: [], keep: ['m1'] });
    expect([...brain.held.keys()]).toEqual(['m1']);
  });

  it('sends everything again when Ava Brain lost what it had', async () => {
    const { sync, brain, records, sent, later } = setup();
    records.push(meeting('m1', 10), meeting('m2', 20));
    await sync.tick();
    brain.held.clear();
    later();
    await sync.tick();
    expect(sent).toHaveLength(2);
    expect(sent[1].meetings.map(item => item.id)).toEqual(['m2', 'm1']);
    expect(brain.held.size).toBe(2);
  });

  it('cuts a long transcript, says how long it was, and keeps parts under their size', async () => {
    const { sync, brain, records, segments, sent } = setup();
    for (let index = 0; index < 60; index += 1) records.push(meeting(`m${index}`, 1000 + index));
    const words = 'word '.repeat(4000);
    for (let t = 0; t < 40; t += 1) segments.push(segment('m59', t * 60, 'Bo', words));
    await sync.tick();
    // 60 meetings: more than one part, all in one tick
    expect(sent.length).toBeGreaterThan(1);
    expect(brain.held.size).toBe(60);
    const long = brain.held.get('m59')!;
    expect(long.transcript.length).toBe(BRAIN_MEETING_TRANSCRIPT_MAX);
    expect(long.transcriptChars).toBeGreaterThan(BRAIN_MEETING_TRANSCRIPT_MAX);
    for (const part of sent) expect(new TextEncoder().encode(JSON.stringify(part)).length).toBeLessThan(3_100_000);
  });
});

describe('a meeting Ava Brain refuses', () => {
  it('is set aside, so the others and the deletions still go, and goes again once it changed', async () => {
    const { sync, brain, records, later, state } = setup();
    records.push(meeting('m1', 10), meeting('bad', 20, { title: 'refuse me' }), meeting('m3', 30));
    await sync.tick();
    expect([...brain.held.keys()].sort()).toEqual(['m1', 'm3']);
    expect(Object.keys(state().refused ?? {})).toEqual(['bad']);
    // Next tick: not tried again, and no full resend (Ava Brain holds what was sent)
    later();
    await sync.tick();
    expect(Object.keys(state().sent).sort()).toEqual(['m1', 'm3']);
    records[1] = meeting('bad', 20, { title: 'Fixed' });
    later();
    await sync.tick();
    expect(brain.held.get('bad')?.title).toBe('Fixed');
    expect(state().refused).toEqual({});
  });
});

describe('a meeting as Ava Brain keeps it', () => {
  it('carries the note, the follow-ups, the tasks said on the call and the workspace, in its schema', () => {
    const record = meeting('m1', 10, {
      workspaceId: 'ws1',
      topic: 'Spring launch',
      note: {
        title: 'Launch sync',
        tldr: ['Launch moves to April.'],
        decisions: ['April 3'],
        actionItems: [{ owner: 'Ada', task: 'Book the venue', due: 'Friday', taskId: 't1' }],
        openQuestions: ['Budget?'],
        participants: ['Ada', 'Bo'],
        personUpdates: [{ name: 'Bo', did: ['Drafted copy'], doing: [], next: ['Ship'], by: null, blockers: [] }],
      },
      callTasks: {
        signal: 'captions',
        tasks: [
          {
            taskId: 't2',
            ownerName: 'Bo',
            said: 'note a task for Bo to send the deck',
            added: ['by Monday'],
            signal: 'captions',
            heardIn: 'k1',
            at: 5,
          },
        ],
      } as MeetingRecord['callTasks'],
    });
    const item = brainMeeting(
      record,
      [segment('m1', 3725, 'Ada', ' Hello '), segment('m1', 5, '', 'First')],
      new Map([['t2', 'open' as const]]),
      new Map([['ws1', 'Launch']]),
    );
    expect(brainMeetingSchema.parse(item)).toEqual(item);
    expect(item).toMatchObject({
      workspace: 'Launch',
      topic: 'Spring launch',
      actions: [{ owner: 'Ada', task: 'Book the venue', due: 'Friday', status: null }],
      callTasks: [{ owner: 'Bo', said: 'note a task for Bo to send the deck by Monday', status: 'open' }],
      followUps: [{ name: 'Bo', next: ['Ship'] }],
      transcript: '[0:05] First\n[1:02:05] Ada: Hello',
    });
  });

  it('keeps only finished meetings, newest first', () => {
    const list = finishedMeetings([
      meeting('a', 1),
      meeting('b', 3, { status: 'failed' }),
      meeting('c', 2, { status: 'finishing' }),
    ]);
    expect(list.map(item => item.id)).toEqual(['b', 'a']);
  });

  it('writes times as the extension’s transcript does', () => {
    expect(stamp(65)).toBe('[1:05]');
    expect(stamp(3600)).toBe('[1:00:00]');
    expect(transcriptText([])).toBe('');
  });
});
