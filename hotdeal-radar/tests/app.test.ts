import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type App } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createLogger } from '../src/log.js';
import type { SourceDef } from '../src/pipeline.js';
import type { FetchResult } from '../src/sources.js';
import { NOW, fakeHttp } from './helpers.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const apps: App[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.stop();
});

function makeApp(sources: SourceDef[] = [], env: Record<string, string> = {}) {
  const app = createApp({
    config: loadConfig({ DATABASE_PATH: ':memory:', PORT: '0', ...env }),
    log: createLogger({ level: 'silent' }),
    sources,
    http: fakeHttp({}),
    now: () => NOW,
  });
  apps.push(app);
  return app;
}

describe('종료', () => {
  it(`[task:hotdeal-radar-phase1:T-21] SIGTERM 을 받으면 종료 코드 0 으로 끝난다`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hotdeal-sigterm-'));
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_PATH: join(dir, 'db.sqlite'), PORT: '0', LOG_LEVEL: 'info' },
    });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`ready 가 안 나옴: ${output}`)), 10000);
      child.stdout.on('data', () => {
        if (output.includes('"msg":"ready"')) {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    child.kill('SIGTERM');
    const code = await new Promise<number | null>((resolve) => child.on('exit', resolve));
    expect(code).toBe(0);
    expect(output).toContain('shutdown complete');
  });

  it(`[task:hotdeal-radar-phase1:T-21] 종료 요청 시 진행 중 수집을 마친 뒤 끝나고 새 작업은 받지 않는다`, async () => {
    let release!: () => void;
    let calls = 0;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow: SourceDef = {
      id: 'slow',
      adapter: {
        id: 'slow',
        fetchLatest: async (): Promise<FetchResult> => {
          calls += 1;
          await gate;
          return { status: 'not_modified', posts: [] };
        },
      },
    };
    const app = makeApp([slow]);
    const cycle = app.runCycle();
    await new Promise((resolve) => setTimeout(resolve, 20));
    let stopped = false;
    const stopping = app.stop().then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(stopped).toBe(false);
    release();
    await cycle;
    await stopping;
    expect(stopped).toBe(true);
    await app.runCycle();
    expect(calls).toBe(1);
  });
});

describe('상태 API', () => {
  it(`[task:hotdeal-radar-phase1:T-23] /healthz 와 /status 는 127.0.0.1 에서만 열리고 DB·소스별 상태를 돌려준다`, async () => {
    const app = makeApp([{ id: 'rss-a', adapter: { id: 'rss-a', fetchLatest: async () => ({ status: 'not_modified', posts: [] }) } }]);
    await app.runCycle();
    const { host, port } = await app.start({ schedule: false });
    expect(host).toBe('127.0.0.1');
    const health = await fetch(`http://127.0.0.1:${port}/healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });
    const status = await fetch(`http://127.0.0.1:${port}/status`);
    expect(status.status).toBe(200);
    const body = (await status.json()) as { db: string; deals: number; sources: Record<string, unknown>[] };
    expect(body.db).toBe('ok');
    expect(body.deals).toBe(0);
    expect(body.sources[0]).toMatchObject({
      id: 'rss-a',
      enabled: true,
      state: 'ok',
      lastSuccessAt: NOW.toISOString(),
      failCount: 0,
    });
    expect(body.sources[0]).toHaveProperty('nextRunAt');
    expect((await fetch(`http://127.0.0.1:${port}/nope`)).status).toBe(404);
  });

  it(`[task:hotdeal-radar-phase1:T-23] 외부 인터페이스 주소로는 열 수 없다`, () => {
    expect(() => loadConfig({ HOST: '0.0.0.0' })).toThrow(/HOST/);
  });
});
