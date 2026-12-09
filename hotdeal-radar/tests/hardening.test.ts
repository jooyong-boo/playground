import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, type App } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createHttpClient, isBlockedAddress } from '../src/http.js';
import { createLogger } from '../src/log.js';
import { collectSource, runPendingJobs, type Ctx, type SourceDef } from '../src/pipeline.js';
import { rssAdapter, type FetchResult } from '../src/sources.js';
import type { Sender } from '../src/telegram.js';
import { NOW, count, fakeHttp, fixture, makeCtx, seedFixtureHistory, startLocalServer } from './helpers.js';

const RSS_URL = 'https://community.example/rss';
const rss: SourceDef = { id: 'rss-a', adapter: rssAdapter({ id: 'rss-a', url: RSS_URL }) };
const dryRun = () => ({ send: vi.fn<Sender['send']>(async () => ({ kind: 'dry_run' as const })) });

function feed(items: { guid: string; title: string; buy?: string; description?: string }[]) {
  const body = items
    .map(
      (i) =>
        `<item><guid>${i.guid}</guid><title>${i.title}</title><link>https://community.example/deal/${i.guid}</link><description>${i.description ?? `구매 ${i.buy ?? `https://shop.example/p/${i.guid}`}`}</description><pubDate>Wed, 09 Dec 2026 04:20:00 GMT</pubDate></item>`,
    )
    .join('');
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${body}</channel></rss>`;
}

async function afterBaseline(items: Parameters<typeof feed>[0]) {
  const pages: Record<string, string> = { [RSS_URL]: fixture('feed-baseline.xml') };
  const made = makeCtx({}, fakeHttp(pages));
  seedFixtureHistory(made.ctx);
  await collectSource(made.ctx, rss);
  pages[RSS_URL] = feed(items);
  await collectSource(made.ctx, rss);
  await runPendingJobs(made.ctx);
  return { ...made, pages };
}

const closers: (() => Promise<void>)[] = [];
const apps: App[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.stop();
  while (closers.length) await closers.pop()!();
});

describe('2단계 정리', () => {
  it('[task:hotdeal-radar-sources:T-01] RSS 본문에 로그인 문구가 있어도 출처는 꺼지지 않고, 글이 없는 HTML 차단 화면만 출처를 막는다', async () => {
    const pages: Record<string, string> = {
      [RSS_URL]: feed([{ guid: 'n1', title: '[쿠팡] 상품 (10,000원/무료)', description: '쿠폰은 로그인이 필요합니다 captcha https://shop.example/p/n1' }]),
    };
    const server = await startLocalServer((req, res) => {
      res.writeHead(200, { 'content-type': req.url === '/rss' ? 'application/rss+xml' : 'text/html' });
      res.end(req.url === '/rss' ? pages[RSS_URL] : '<html><div class="g-recaptcha"></div>로봇이 아닙니다</html>');
    });
    closers.push(server.close);
    const http = createHttpClient({ timeoutMs: 2000, maxBytes: 1_000_000, maxPerHost: 1, allowPrivateNetwork: true });
    const { ctx } = makeCtx({}, http);
    await collectSource(ctx, { id: 'rss-a', adapter: rssAdapter({ id: 'rss-a', url: `${server.url}/rss` }) });
    await collectSource(ctx, { id: 'html-b', adapter: rssAdapter({ id: 'html-b', url: `${server.url}/wall` }) });
    const state = (id: string) => ctx.db.prepare(`SELECT enabled, state FROM sources WHERE id = ?`).get(id);
    expect(state('rss-a')).toEqual({ enabled: 1, state: 'ok' });
    expect(count(ctx, `SELECT count(*) n FROM posts WHERE source_id = 'rss-a'`)).toBe(1);
    expect(state('html-b')).toEqual({ enabled: 0, state: 'blocked' });
  });

  it('[task:hotdeal-radar-sources:T-02] 배송비 미확인·품절·종료·허위 할인 딜의 가격은 비교 이력에 들어가지 않는다', async () => {
    const { ctx } = await afterBaseline([
      { guid: 'h1', title: '[쿠팡] 로지텍 K380 블루투스 키보드 (30,000원)' },
      { guid: 'h2', title: '[쿠팡] 로지텍 K380 블루투스 키보드 품절 (20,000원/무료)' },
      { guid: 'h3', title: '[쿠팡] 로지텍 K380 블루투스 키보드 종료 (21,000원/무료)' },
      { guid: 'h4', title: '[쿠팡] 필립스 전동칫솔 70% 할인 (99,000원/무료)' },
      { guid: 'h5', title: '[쿠팡] 로지텍 K380 블루투스 키보드 (36,000원/무료)' },
    ]);
    const observed = (
      ctx.db.prepare(`SELECT payable_amount FROM price_observations WHERE deal_id IS NOT NULL ORDER BY id`).all() as {
        payable_amount: number;
      }[]
    ).map((row) => row.payable_amount);
    expect(observed).toEqual([36_000]);
  });

  it('[task:hotdeal-radar-sources:T-03] 이전 알림이 failed 여도 같은 가격의 다음 딜은 새 outbox 행이 되고, outbox 에 못 들어간 딜은 approved 로 남지 않는다', async () => {
    const mouse = '[쿠팡] 로지텍 MX Master 3S 무선 마우스 타임딜 (89,000원/무료)';
    const { ctx, pages } = await afterBaseline([]);
    // 가격 기록 없이 실패로 끝난 이전 알림(같은 제품·같은 가격)
    const productId = (ctx.db.prepare(`SELECT id FROM products WHERE model LIKE '%mx master 3s%'`).get() as { id: number }).id;
    ctx.db.exec(`
      INSERT INTO posts (id, source_id, external_id, title, discovered_at, status) VALUES (900, 'rss-a', 'old', '이전 글', '${NOW.toISOString()}', 'evaluated');
      INSERT INTO deals (id, product_id, post_id, availability, discovered_at, status) VALUES (900, ${productId}, 900, 'unknown', '${NOW.toISOString()}', 'approved');
      INSERT INTO notification_outbox (deal_id, product_id, reason, payable_amount, idempotency_key, message, state, created_at)
        VALUES (900, ${productId}, 'new', 89000, '${productId}:new:89000:0', '이전 알림', 'failed', '${NOW.toISOString()}');
    `);
    pages[RSS_URL] = feed([{ guid: 'm2', title: mouse }]);
    await collectSource(ctx, rss);
    await runPendingJobs(ctx);
    expect(count(ctx, `SELECT count(*) n FROM notification_outbox WHERE state = 'pending'`)).toBe(1);

    ctx.db.exec(`CREATE TRIGGER drop_outbox BEFORE INSERT ON notification_outbox BEGIN SELECT RAISE(IGNORE); END;`);
    pages[RSS_URL] = feed([{ guid: 'm2', title: mouse }, { guid: 'm3', title: '[쿠팡] 로지텍 MX Master 3S 무선 마우스 타임딜 (79,000원/무료)' }]);
    await collectSource(ctx, rss);
    await runPendingJobs(ctx);
    const m3 = ctx.db
      .prepare(`SELECT d.status FROM deals d JOIN posts p ON p.id = d.post_id WHERE p.external_id = 'm3'`)
      .get() as { status: string };
    expect(m3.status).not.toBe('approved');
  });

  function appWith(sources: SourceDef[], extra: Partial<Parameters<typeof createApp>[0]> = {}) {
    const app = createApp({
      config: loadConfig({ DATABASE_PATH: ':memory:', PORT: '0', MAX_SOURCE_CONCURRENCY: '1' }),
      log: createLogger({ level: 'silent' }),
      sources,
      http: fakeHttp({}),
      now: () => NOW,
      ...extra,
    });
    apps.push(app);
    return app;
  }

  const counting = (id: string, result: FetchResult = { status: 'not_modified', posts: [] }) => {
    const calls = { n: 0 };
    const def: SourceDef = { id, adapter: { id, fetchLatest: async () => ((calls.n += 1), result) } };
    return { def, calls };
  };

  it('[task:hotdeal-radar-sources:T-04] collect:once 는 429·백오프 중인 출처를 다시 요청하지 않고, dry-run 이면 대기 알림을 소비하지 않는다', async () => {
    const limited = counting('limited');
    const healthy = counting('healthy');
    const sender = dryRun();
    const app = appWith([limited.def, healthy.def], { sender, outboxMode: 'preview' });
    const future = new Date(NOW.getTime() + 60_000).toISOString();
    app.ctx.db.exec(`
      INSERT INTO sources (id, interval_seconds, state, next_run_at) VALUES ('limited', 300, 'rate_limited', '${future}');
      INSERT INTO posts (id, source_id, external_id, title, discovered_at, status) VALUES (1, 'limited', 'x', '글', '${NOW.toISOString()}', 'evaluated');
      INSERT INTO deals (id, post_id, availability, discovered_at, status) VALUES (1, 1, 'unknown', '${NOW.toISOString()}', 'approved');
      INSERT INTO notification_outbox (deal_id, reason, idempotency_key, message, state, created_at, next_attempt_at)
        VALUES (1, 'new', 'k', '대기 알림', 'pending', '${NOW.toISOString()}', '${NOW.toISOString()}');
    `);
    await app.runCycle({ force: true });
    expect(limited.calls.n).toBe(0);
    expect(healthy.calls.n).toBe(1);
    expect(sender.send).toHaveBeenCalledWith('대기 알림');
    expect(count(app.ctx as Ctx, `SELECT count(*) n FROM notification_outbox WHERE state = 'pending'`)).toBe(1);
  });

  it('[task:hotdeal-radar-sources:T-05] 종료 요청 뒤에는 대기열에 남은 출처를 새로 수집하지 않는다', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow: SourceDef = {
      id: 'slow',
      adapter: { id: 'slow', fetchLatest: async () => (await gate, { status: 'not_modified', posts: [] }) },
    };
    const next = counting('next');
    const app = appWith([slow, next.def]);
    const cycle = app.runCycle();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const stopping = app.stop();
    release();
    await cycle;
    await stopping;
    expect(next.calls.n).toBe(0);
  });

  it('[task:hotdeal-radar-sources:T-06] NAT64·6to4·IPv4 호환·site-local 대역을 막고, 타임아웃도 상한 있는 백오프로 재시도한다', async () => {
    for (const address of ['64:ff9b::a9fe:a9fe', '2002:7f00:1::', '::7f00:1', 'fec0::1']) {
      expect(isBlockedAddress(address), address).toBe(true);
    }
    const server = await startLocalServer(() => {
      /* 응답하지 않는다 */
    });
    closers.push(server.close);
    const sleeps: number[] = [];
    const http = createHttpClient({
      timeoutMs: 100,
      maxBytes: 1000,
      maxPerHost: 1,
      allowPrivateNetwork: true,
      maxRetries: 2,
      retryBaseMs: 300,
      retryMaxMs: 400,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(await http.get(server.url)).toMatchObject({ kind: 'error', error: 'timeout' });
    expect(sleeps).toEqual([300, 400]);
  });
});

