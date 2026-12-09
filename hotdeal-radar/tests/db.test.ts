import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { backupDb, migrate, openDb, restoreDb } from '../src/db.js';

const TABLES = [
  'sources', 'posts', 'products', 'deals', 'evidence', 'price_observations',
  'evaluations', 'jobs', 'notification_outbox', 'ai_usage',
];

function uniqueIndexColumns(db: ReturnType<typeof openDb>, table: string): string[][] {
  const indexes = db.prepare(`PRAGMA index_list(${table})`).all() as { name: string; unique: number }[];
  return indexes
    .filter((index) => index.unique === 1)
    .map((index) =>
      (db.prepare(`PRAGMA index_info(${index.name})`).all() as { name: string }[]).map((c) => c.name),
    );
}

const schemaDump = (db: ReturnType<typeof openDb>) =>
  JSON.stringify(db.prepare(`SELECT type, name, sql FROM sqlite_master ORDER BY name`).all());

describe('DB', () => {
  it(`[task:hotdeal-radar-phase1:T-03] 빈 DB 에 migrate 하면 테이블과 유니크 인덱스가 생기고, 다시 실행해도 바뀌지 않는다`, () => {
    const db = openDb(':memory:');
    const names = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map(
      (row) => row.name,
    );
    for (const table of TABLES) expect(names).toContain(table);
    expect(uniqueIndexColumns(db, 'posts')).toContainEqual(['source_id', 'external_id']);
    expect(uniqueIndexColumns(db, 'products')).toContainEqual(['product_key']);
    expect(uniqueIndexColumns(db, 'notification_outbox')).toContainEqual(['idempotency_key']);

    const before = schemaDump(db);
    expect(migrate(db)).toBe(0);
    expect(schemaDump(db)).toBe(before);
  });

  it(`[task:hotdeal-radar-phase1:T-22] backup API 로 만든 백업을 복원하면 딜·알림 이력이 원본과 같다`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hotdeal-backup-'));
    const db = openDb(join(dir, 'live.sqlite'));
    db.exec(`
      INSERT INTO sources (id, interval_seconds) VALUES ('rss-a', 300);
      INSERT INTO posts (id, source_id, external_id, title, discovered_at, status)
        VALUES (1, 'rss-a', 'x1', '테스트 글', '2026-12-09T04:00:00.000Z', 'new');
      INSERT INTO products (id, product_key, condition, origin) VALUES (1, 'k|-|unknown|unknown|x1', 'unknown', 'unknown');
      INSERT INTO deals (id, product_id, post_id, availability, discovered_at, status, score, track)
        VALUES (1, 1, 1, 'unknown', '2026-12-09T04:00:00.000Z', 'approved', 81, 'price');
      INSERT INTO notification_outbox (deal_id, product_id, reason, payable_amount, idempotency_key, message, state, created_at)
        VALUES (1, 1, 'new', 89000, '1:new:89000:0', '메시지', 'sent', '2026-12-09T04:00:01.000Z');
    `);
    const backupPath = join(dir, 'backup.sqlite');
    await backupDb(db, backupPath);
    const restoredPath = join(dir, 'restored.sqlite');
    await restoreDb(backupPath, restoredPath);
    const restored = openDb(restoredPath);
    for (const table of ['deals', 'notification_outbox']) {
      expect(restored.prepare(`SELECT * FROM ${table} ORDER BY id`).all()).toEqual(
        db.prepare(`SELECT * FROM ${table} ORDER BY id`).all(),
      );
    }
  });
});
