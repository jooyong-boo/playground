import type { Db } from './db.js';

export interface Job {
  id: number;
  type: string;
  entityId: number;
  attempts: number;
}

const iso = (date: Date) => date.toISOString();

export function enqueueJob(db: Db, type: string, entityId: number, now: Date, priority = 0): void {
  db.prepare(
    `INSERT OR IGNORE INTO jobs (type, entity_id, priority, next_attempt_at) VALUES (?, ?, ?, ?)`,
  ).run(type, entityId, priority, iso(now));
}

/** 대기 중이거나 lease 가 만료된 작업 하나를 lease 를 걸고 가져온다. */
export function claimJob(db: Db, now: Date, leaseMs: number): Job | null {
  const row = db
    .prepare(
      `UPDATE jobs SET state = 'running', attempts = attempts + 1, lease_until = ?
       WHERE id = (
         SELECT id FROM jobs
         WHERE (state = 'pending' AND next_attempt_at <= ?) OR (state = 'running' AND lease_until < ?)
         ORDER BY priority DESC, id
         LIMIT 1
       )
       RETURNING id, type, entity_id, attempts`,
    )
    .get(iso(new Date(now.getTime() + leaseMs)), iso(now), iso(now)) as
    | { id: number; type: string; entity_id: number; attempts: number }
    | undefined;
  return row ? { id: row.id, type: row.type, entityId: row.entity_id, attempts: row.attempts } : null;
}

export function completeJob(db: Db, id: number): void {
  db.prepare(`UPDATE jobs SET state = 'done', lease_until = NULL, last_error = NULL WHERE id = ?`).run(id);
}

const MAX_JOB_ATTEMPTS = 5;
const JOB_RETRY_BASE_MS = 30_000;

export function failJob(db: Db, job: Job, error: string, now: Date): void {
  const giveUp = job.attempts >= MAX_JOB_ATTEMPTS;
  db.prepare(
    `UPDATE jobs SET state = ?, lease_until = NULL, last_error = ?, next_attempt_at = ? WHERE id = ?`,
  ).run(giveUp ? 'failed' : 'pending', error, iso(new Date(now.getTime() + JOB_RETRY_BASE_MS * 2 ** job.attempts)), job.id);
}

/** 종료할 때 쥐고 있던 lease 를 돌려 놓아 다음 기동에서 바로 이어 받게 한다. */
export function releaseRunningJobs(db: Db): void {
  db.prepare(`UPDATE jobs SET state = 'pending', lease_until = NULL WHERE state = 'running'`).run();
}
