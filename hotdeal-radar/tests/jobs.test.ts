import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db.js';
import { claimJob, completeJob, enqueueJob } from '../src/jobs.js';
import { NOW } from './helpers.js';

const LEASE = 60_000;
const at = (ms: number) => new Date(NOW.getTime() + ms);

describe('작업 큐', () => {
  it(`[task:hotdeal-radar-phase1:T-20] lease 가 만료된 작업은 다시 가져가 처리한다`, () => {
    const db = openDb(':memory:');
    enqueueJob(db, 'evaluate', 7, NOW);
    const first = claimJob(db, NOW, LEASE)!;
    expect(first.entityId).toBe(7);
    expect(claimJob(db, at(LEASE - 1), LEASE)).toBeNull();
    const again = claimJob(db, at(LEASE + 1), LEASE)!;
    expect(again.id).toBe(first.id);
    expect(again.attempts).toBe(2);
    completeJob(db, again.id);
    expect(claimJob(db, at(LEASE * 10), LEASE)).toBeNull();
  });

  it(`[task:hotdeal-radar-phase1:T-20] 프로세스를 다시 띄워도 작업과 이력이 DB 에 남는다`, () => {
    const path = join(mkdtempSync(join(tmpdir(), 'hotdeal-jobs-')), 'db.sqlite');
    const db = openDb(path);
    db.exec(`INSERT INTO sources (id, interval_seconds) VALUES ('rss-a', 300)`);
    enqueueJob(db, 'evaluate', 1, NOW);
    claimJob(db, NOW, LEASE);
    db.close();

    const reopened = openDb(path);
    expect(reopened.prepare(`SELECT id FROM sources`).all()).toEqual([{ id: 'rss-a' }]);
    expect(claimJob(reopened, at(LEASE + 1), LEASE)?.entityId).toBe(1);
  });
});
