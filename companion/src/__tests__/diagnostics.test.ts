import { DatabaseSync } from 'node:sqlite';
import { statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DESKTOP_DIAGNOSTICS_ROUTES, desktopDiagnosticsReplySchema } from '@protocol';
import { JOB_STUCK_MS, stuckJobs } from '../diagnostics/routes';
import { addSighting, DIAGNOSTICS_FILE, DiagnosticsRing, readRing, RING_MAX } from '../diagnostics/ring';
import { JobStore } from '../jobs/store';
import { diagnosticsSummary } from '../keys/status';
import { startTestBrain, tempDir } from './helpers';

const dirs: { remove: () => void }[] = [];
afterEach(() => dirs.splice(0).forEach(dir => dir.remove()));

describe('the diagnostics ring (#177)', () => {
  it('counts the same thing up, keeps the newest distinct things, and clips names', () => {
    let ring = addSighting([], 'tools_cut', 'Linear', 'Lists 240 tools', 1);
    ring = addSighting(ring, 'tools_cut', 'Linear', 'Lists 250 tools', 5);
    expect(ring).toEqual([
      { kind: 'tools_cut', name: 'Linear', detail: 'Lists 250 tools', count: 2, firstAt: 1, lastAt: 5 },
    ]);
    for (let i = 0; i < RING_MAX + 5; i++) ring = addSighting(ring, 'start_failed', `part ${i}`, null, 10 + i);
    expect(ring).toHaveLength(RING_MAX);
    expect(ring[0].name).toBe(`part ${RING_MAX + 4}`);
    expect(addSighting([], 'tell_failed', `  a\n${'x'.repeat(300)}`, null, 1)[0].name).toHaveLength(120);
  });

  it('keeps the ring in a private file Ava Keys can read, survives a restart, and lets him dismiss', () => {
    const dir = tempDir();
    dirs.push(dir);
    let now = 1000;
    const ring = new DiagnosticsRing({ dataDir: dir.path, now: () => now });
    ring.note('tell_failed', 'A task’s result on WhatsApp');
    now = 2000;
    ring.note('tell_failed', 'A task’s result on WhatsApp');
    expect(statSync(join(dir.path, DIAGNOSTICS_FILE)).mode & 0o777).toBe(0o600);
    const again = new DiagnosticsRing({ dataDir: dir.path, now: () => now });
    expect(again.list()).toMatchObject([{ kind: 'tell_failed', count: 2, firstAt: 1000, lastAt: 2000 }]);
    expect(again.dismiss('tell_failed', 'A task’s result on WhatsApp')).toBe(true);
    expect(readRing(dir.path)).toEqual([]);
    expect(again.dismiss('tell_failed', 'nothing')).toBe(false);
    again.note('tools_cut', 'Big', 'Lists 205 tools');
    again.clear('tools_cut', 'Big');
    expect(readRing(dir.path)).toEqual([]);
  });

  it('reads a broken or foreign file as an empty ring, and never throws on a note', () => {
    const dir = tempDir();
    dirs.push(dir);
    writeFileSync(join(dir.path, DIAGNOSTICS_FILE), '{"entries":[{"kind":"evil","name":"x"},"y"]}');
    expect(readRing(dir.path)).toEqual([]);
    writeFileSync(join(dir.path, DIAGNOSTICS_FILE), 'not json');
    expect(readRing(dir.path)).toEqual([]);
    const ring = new DiagnosticsRing({ dataDir: join(dir.path, 'missing', 'folder'), now: () => 1 });
    expect(() => ring.note('start_failed', 'Connectors')).not.toThrow();
    expect(ring.list()).toHaveLength(1);
    expect(() => ring.dismiss('start_failed', 'Connectors')).not.toThrow();
    expect(ring.list()).toEqual([]);
    const entry = { kind: 'tell_failed', name: 'x', detail: null, firstAt: 1, lastAt: 2 };
    writeFileSync(
      join(dir.path, DIAGNOSTICS_FILE),
      JSON.stringify({
        entries: [
          { ...entry, count: 1.5 },
          { ...entry, count: -1 },
          { ...entry, count: 3 },
        ],
      }),
    );
    expect(readRing(dir.path)).toMatchObject([{ count: 3 }]);
  });

  it('finds a task still running long after its time limit, but not one waiting for his click', () => {
    const store = new JobStore(new DatabaseSync(':memory:'));
    const make = (title: string) => {
      const job = store.add({
        title,
        instructions: '',
        origin: 'app',
        status: 'queued',
        schedule: null,
        nextAt: 0,
        at: 0,
      });
      store.update(job.id, { status: 'running' }, 0);
      store.startRun(job.id, 0);
      return job;
    };
    const job = make('His private errand');
    const waiting = make('Other');
    store.update(waiting.id, { note: 'Waiting for your click in Chrome' }, 0);
    expect(stuckJobs(store, JOB_STUCK_MS - 1)).toEqual([]);
    const stuck = stuckJobs(store, JOB_STUCK_MS + 60_000);
    expect(stuck).toEqual([
      {
        kind: 'job_stuck',
        name: job.id,
        detail: 'Running for 31 minutes',
        count: 1,
        firstAt: 0,
        lastAt: JOB_STUCK_MS + 60_000,
      },
    ]);
    // Named by id, never by his words
    expect(JSON.stringify(stuck)).not.toContain('errand');
  });

  it('get_status says counts by kind and the newest names, never a detail', () => {
    const summary = diagnosticsSummary([
      { kind: 'tools_cut', name: 'Linear', detail: 'Lists 240 tools', count: 2, firstAt: 1, lastAt: 5 },
      { kind: 'start_failed', name: 'Connectors', detail: null, count: 1, firstAt: 2, lastAt: 3 },
    ]);
    expect(summary).toEqual({
      counts: { tools_cut: 2, start_failed: 1 },
      newest: [
        { kind: 'tools_cut', name: 'Linear', count: 2, lastAt: 5 },
        { kind: 'start_failed', name: 'Connectors', count: 1, lastAt: 3 },
      ],
    });
    expect(JSON.stringify(summary)).not.toContain('240');
  });

  it('serves the ring to the app', async () => {
    const test = await startTestBrain();
    try {
      const reply = await test.api(DESKTOP_DIAGNOSTICS_ROUTES.list, {
        method: 'POST',
        origin: null,
        token: test.brain.desktopToken,
        body: '{}',
      });
      expect(reply.status).toBe(200);
      expect(desktopDiagnosticsReplySchema.parse(await reply.json()).entries).toEqual([]);
    } finally {
      await test.stop();
    }
  });
});
