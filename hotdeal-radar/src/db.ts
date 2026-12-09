import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';

export type Db = DatabaseSync;

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);

export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`);
  migrate(db);
  return db;
}

/** 적용 안 된 migration 을 순서대로 적용하고 적용한 개수를 돌려준다. */
export function migrate(db: Db): number {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`);
  const applied = new Set(
    (db.prepare(`SELECT version FROM schema_migrations`).all() as { version: string }[]).map((r) => r.version),
  );
  const pending = readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith('.sql') && !applied.has(file))
    .sort();
  for (const file of pending) {
    tx(db, () => {
      db.exec(readFileSync(new URL(file, MIGRATIONS_DIR), 'utf8'));
      db.prepare(`INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)`).run(file, new Date().toISOString());
    });
  }
  return pending.length;
}

export function tx<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** WAL 을 포함한 일관된 스냅숏을 SQLite Online Backup API 로 만든다. */
export async function backupDb(db: Db, destination: string): Promise<void> {
  mkdirSync(dirname(destination), { recursive: true });
  await backup(db, destination);
}

/** 백업 파일을 새 경로로 되살린다. 대상 DB 는 열려 있지 않아야 한다. */
export async function restoreDb(backupPath: string, destination: string): Promise<void> {
  const source = new DatabaseSync(backupPath, { readOnly: true });
  try {
    await backupDb(source, destination);
  } finally {
    source.close();
  }
}
