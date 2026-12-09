import { describe, expect, it, vi } from 'vitest';
import { collectSource, processOutbox, runPendingJobs, type Ctx, type SourceDef } from '../src/pipeline.js';
import { htmlAdapter, rssAdapter } from '../src/sources.js';
import type { Sender } from '../src/telegram.js';
import { NOW, SELECTORS, count, fakeHttp, fixture, makeCtx, seedFixtureHistory } from './helpers.js';

const RSS_URL = 'https://community.example/rss';
const HTML_URL = 'https://board.example/hotdeal';

function spySender() {
  return { send: vi.fn<Sender['send']>(async () => ({ kind: 'dry_run' as const })) };
}

function setup(pages: Record<string, string>) {
  const http = fakeHttp(pages);
  const made = makeCtx({ ALERT_MIN_SCORE: '80' }, http) // 1단계 발송 기준으로 흐름을 본다;
  seedFixtureHistory(made.ctx);
  return { ...made, pages };
}

async function cycle(ctx: Ctx, defs: SourceDef[], sender: Sender) {
  for (const def of defs) await collectSource(ctx, def);
  await runPendingJobs(ctx);
  return processOutbox(ctx, sender);
}

const rss: SourceDef = { id: 'rss-a', adapter: rssAdapter({ id: 'rss-a', url: RSS_URL }) };
const html: SourceDef = { id: 'html-b', adapter: htmlAdapter({ id: 'html-b', url: HTML_URL, selectors: SELECTORS }) };
const outboxCount = (ctx: Ctx) => count(ctx, `SELECT count(*) n FROM notification_outbox`);

function rssFeed(items: { guid: string; title: string; link: string; buy?: string }[]) {
  const body = items
    .map(
      (i) =>
        `<item><guid>${i.guid}</guid><title>${i.title}</title><link>${i.link}</link><description>구매 ${i.buy ?? ''}</description><pubDate>Wed, 09 Dec 2026 04:20:00 GMT</pubDate></item>`,
    )
    .join('');
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${body}</channel></rss>`;
}

describe('끝까지 흐름', () => {
  it(`[task:hotdeal-radar-phase1:T-08] 첫 기동은 기존 글을 baseline 으로만 등록하고 알림 0건이다`, async () => {
    const { ctx } = setup({ [RSS_URL]: fixture('feed-new.xml') });
    const sender = spySender();
    const summary = await collectSource(ctx, rss);
    expect(summary.baseline).toBe(true);
    await runPendingJobs(ctx);
    await processOutbox(ctx, sender);
    expect(count(ctx, `SELECT count(*) n FROM posts WHERE status = 'baseline'`)).toBe(9);
    expect(outboxCount(ctx)).toBe(0);
    expect(sender.send).not.toHaveBeenCalled();
  });

  it(`[task:hotdeal-radar-phase1:T-09] fixture 시나리오에서 알림 후보가 정확히 1건 생기고 다시 실행하면 0건이다`, async () => {
    const { ctx, pages } = setup({ [RSS_URL]: fixture('feed-baseline.xml') });
    const sender = spySender();
    await cycle(ctx, [rss], sender);
    pages[RSS_URL] = fixture('feed-new.xml');

    await cycle(ctx, [rss], sender);
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(sender.send.mock.calls[0]![0]).toContain('MX Master 3S');
    const rows = ctx.db.prepare(`SELECT state FROM notification_outbox`).all() as { state: string }[];
    expect(rows).toEqual([{ state: 'dry_run' }]);

    await cycle(ctx, [rss], sender);
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(outboxCount(ctx)).toBe(1);
  });

  it(`[task:hotdeal-radar-phase1:T-15] 70~79점 가격형은 후보함에만 저장되고 알림은 가지 않는다`, async () => {
    const { ctx, pages } = setup({ [RSS_URL]: fixture('feed-baseline.xml') });
    const sender = spySender();
    await cycle(ctx, [rss], sender);
    pages[RSS_URL] = fixture('feed-new.xml');
    await cycle(ctx, [rss], sender);
    const keyboard = ctx.db
      .prepare(
        `SELECT d.status, d.score FROM deals d JOIN posts p ON p.id = d.post_id WHERE p.external_id = 'a-206'`,
      )
      .get() as { status: string; score: number };
    expect(keyboard.status).toBe('candidate');
    expect(keyboard.score).toBeGreaterThanOrEqual(70);
    expect(keyboard.score).toBeLessThan(80);
    expect(sender.send.mock.calls.some(([text]) => text.includes('K380'))).toBe(false);
  });

  it(`[task:hotdeal-radar-phase1:T-10] 100개 fixture 를 다시 수집해도 중복 알림 0건, 교차 게시된 같은 제품은 1건만 알린다`, async () => {
    const items = Array.from({ length: 98 }, (_, i) => ({
      guid: `bulk-${i}`,
      title: `[쿠팡] 이력없는 생활용품 ${i}호 (${(i + 1) * 1000}원/무료)`,
      link: `https://community.example/deal/bulk-${i}`,
      buy: `https://shop.example/p/bulk-${i}`,
    }));
    items.push(
      {
        guid: 'a-201',
        title: '[쿠팡] 로지텍 MX Master 3S 무선 마우스 타임딜 (89,000원/무료)',
        link: 'https://community.example/deal/201',
        buy: 'https://shop.example/p/201?itemId=7',
      },
      {
        guid: 'a-201-repost',
        title: '[쿠팡] 로지텍 MX Master 3S 무선 마우스 타임딜 재업 (89,000원/무료)',
        link: 'https://community.example/deal/201-2',
        buy: 'https://shop.example/p/201?itemId=7',
      },
    );
    expect(items).toHaveLength(100);
    const { ctx, pages } = setup({
      [RSS_URL]: fixture('feed-baseline.xml'),
      [HTML_URL]: fixture('list.html').replace(
        /<li class="deal">[\s\S]*<\/li>/,
        '<li class="deal"><a class="title" href="/deal/old">[네이버] 예전 글 (1,000원/무료)</a><span class="price">1,000원</span></li>',
      ),
    });
    const sender = spySender();
    await cycle(ctx, [rss, html], sender);
    pages[RSS_URL] = rssFeed(items);
    pages[HTML_URL] = fixture('list.html');

    await cycle(ctx, [rss, html], sender);
    await cycle(ctx, [rss, html], sender);
    expect(count(ctx, `SELECT count(*) n FROM posts WHERE status != 'baseline'`)).toBe(102);
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(outboxCount(ctx)).toBe(1);
    const group = ctx.db
      .prepare(
        `SELECT p.external_id, d.product_id, d.status FROM deals d JOIN posts p ON p.id = d.post_id
         WHERE p.external_id IN ('a-201', 'a-201-repost', 'https://board.example/deal/302') ORDER BY d.id`,
      )
      .all() as { external_id: string; product_id: number; status: string }[];
    expect(group).toHaveLength(3);
    expect(new Set(group.map((row) => row.product_id)).size).toBe(1);
    expect(group.map((row) => row.status)).toEqual(['approved', 'duplicate', 'duplicate']);
  });

  it(`[task:hotdeal-radar-phase1:T-16] 알린 제품의 같은 글 재업로드는 0건, 품절 뒤 재입고와 큰 가격 하락은 각 1건이다`, async () => {
    const mouse = (guid: string, title: string) => ({
      guid,
      title,
      link: `https://community.example/deal/${guid}`,
      buy: 'https://shop.example/p/201?itemId=7',
    });
    const { ctx, pages, clock } = setup({ [RSS_URL]: fixture('feed-baseline.xml') });
    const sender = spySender();
    await cycle(ctx, [rss], sender);
    const feed: ReturnType<typeof mouse>[] = [];
    const step = async (item: ReturnType<typeof mouse>) => {
      feed.push(item);
      pages[RSS_URL] = rssFeed(feed);
      clock.t = new Date(clock.t.getTime() + 600_000);
      await cycle(ctx, [rss], sender);
      return sender.send.mock.calls.length;
    };
    expect(await step(mouse('m1', '[쿠팡] 로지텍 MX Master 3S 무선 마우스 타임딜 (89,000원/무료)'))).toBe(1);
    expect(await step(mouse('m2', '[쿠팡] 로지텍 MX Master 3S 무선 마우스 타임딜 (89,000원/무료)'))).toBe(1);
    expect(await step(mouse('m3', '[쿠팡] 로지텍 MX Master 3S 무선 마우스 (86,000원/무료)'))).toBe(1);
    expect(await step(mouse('m4', '[쿠팡] 로지텍 MX Master 3S 무선 마우스 품절 (89,000원/무료)'))).toBe(1);
    expect(await step(mouse('m5', '[쿠팡] 로지텍 MX Master 3S 무선 마우스 재입고 (89,000원/무료)'))).toBe(2);
    expect(sender.send.mock.calls[1]![0]).toContain('재입고');
    expect(await step(mouse('m6', '[쿠팡] 로지텍 MX Master 3S 무선 마우스 재입고 (89,000원/무료)'))).toBe(2);
    expect(await step(mouse('m7', '[쿠팡] 로지텍 MX Master 3S 무선 마우스 (79,000원/무료)'))).toBe(3);
    expect(sender.send.mock.calls[2]![0]).toContain('가격 하락');
  });

  it(`[task:hotdeal-radar-phase1:T-17] 기준을 충족하는 딜이 없으면 전송 함수가 한 번도 호출되지 않는다`, async () => {
    const { ctx, pages } = setup({ [RSS_URL]: fixture('feed-baseline.xml') });
    const sender = spySender();
    await cycle(ctx, [rss], sender);
    pages[RSS_URL] = fixture('feed-new.xml').replace(/<item><guid>a-201<\/guid>[\s\S]*?<\/item>/, '');
    await cycle(ctx, [rss], sender);
    expect(count(ctx, `SELECT count(*) n FROM deals`)).toBeGreaterThan(0);
    expect(sender.send).not.toHaveBeenCalled();
  });

  it(`[task:hotdeal-radar-phase1:T-18] DB 에는 시각을 UTC 로 저장한다`, async () => {
    const { ctx } = setup({ [RSS_URL]: fixture('feed-new.xml') });
    await collectSource(ctx, rss);
    const post = ctx.db.prepare(`SELECT discovered_at, published_at FROM posts WHERE external_id = 'a-201'`).get() as {
      discovered_at: string;
      published_at: string;
    };
    expect(post.discovered_at).toBe(NOW.toISOString());
    expect(post.published_at).toBe('2026-12-09T04:21:00.000Z');
  });
});
