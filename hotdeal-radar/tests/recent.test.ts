import { request } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, type App } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createLogger } from '../src/log.js';
import { collectSource, processOutbox, runPendingJobs, type SourceDef } from '../src/pipeline.js';
import { rssAdapter } from '../src/sources.js';
import type { Sender } from '../src/telegram.js';
import { NOW, fakeHttp, fixture, seedFixtureHistory } from './helpers.js';

const RSS_URL = 'https://community.example/rss';
const apps: App[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.stop();
});

function getWithHost(port: number, path: string, host: string) {
  return new Promise<number>((done, fail) => {
    request({ host: '127.0.0.1', port, path, headers: { host } }, (res) => {
      res.resume();
      done(res.statusCode ?? 0);
    })
      .on('error', fail)
      .end();
  });
}

describe('최근 알림 API', () => {
  it('[task:hotdeal-radar-app:T-02] GET /recent 는 최근 발송 알림을 최신순으로 돌려주고, loopback 이 아닌 Host 는 거절한다', async () => {
    const pages: Record<string, string> = { [RSS_URL]: fixture('feed-baseline.xml') };
    const http = fakeHttp(pages);
    const rss: SourceDef = { id: 'rss-a', adapter: rssAdapter({ id: 'rss-a', url: RSS_URL }) };
    const app = createApp({
      config: loadConfig({ DATABASE_PATH: ':memory:', PORT: '0' }),
      log: createLogger({ level: 'silent' }),
      sources: [rss],
      http,
      now: () => NOW,
    });
    apps.push(app);
    seedFixtureHistory(app.ctx);
    await collectSource(app.ctx, rss);
    pages[RSS_URL] = fixture('feed-new.xml');
    await collectSource(app.ctx, rss);
    await runPendingJobs(app.ctx);
    const sender = { send: vi.fn<Sender['send']>(async () => ({ kind: 'dry_run' as const })) };
    await processOutbox(app.ctx, sender);
    const sent = app.ctx.db.prepare(`SELECT count(*) n FROM notification_outbox WHERE state = 'dry_run'`).get() as { n: number };
    expect(sent.n).toBeGreaterThan(0);

    const { port } = await app.start({ schedule: false });
    const res = await fetch(`http://127.0.0.1:${port}/recent`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: { id: number; title: string; payable: number | null; url: string | null; sentAt: string; state: string }[] };
    expect(body.items).toHaveLength(sent.n);
    expect(body.items[0]).toMatchObject({ title: expect.any(String), url: expect.stringMatching(/^https?:\/\//), state: 'dry_run', sentAt: NOW.toISOString() });
    const ids = body.items.map((i) => i.id);
    expect(ids).toEqual([...ids].sort((a, b) => b - a));

    expect(await getWithHost(port, '/recent', 'evil.example')).toBe(403);
    expect(await getWithHost(port, '/recent', `localhost:${port}`)).toBe(200);
  });
});
