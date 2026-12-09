import { describe, expect, it } from 'vitest';
import { collectSource } from '../src/pipeline.js';
import { htmlAdapter, rssAdapter } from '../src/sources.js';
import { NOW, SELECTORS, count, fakeHttp, fixture, makeCtx } from './helpers.js';

describe('수집 어댑터', () => {
  it(`[task:hotdeal-radar-phase1:T-04] fixture RSS 가 RawPost 를 채우고 게시 시각이 없으면 publishedAt 은 null 이다`, async () => {
    const url = 'https://community.example/rss';
    const result = await rssAdapter({ id: 'rss-a', url }).fetchLatest({
      http: fakeHttp({ [url]: fixture('feed-new.xml') }),
      now: NOW,
    });
    expect(result.status).toBe('ok');
    const mouse = result.posts.find((p) => p.externalId === 'a-201')!;
    expect(mouse).toMatchObject({
      source: 'rss-a',
      title: '[쿠팡] 로지텍 MX Master 3S 무선 마우스 타임딜 (89,000원/무료)',
      url: 'https://community.example/deal/201?utm_source=rss',
      purchaseUrl: 'https://shop.example/p/201?itemId=7&utm_medium=x',
      publishedAt: '2026-12-09T04:21:00.000Z',
      discoveredAt: NOW.toISOString(),
    });
    expect(mouse.rawPriceText).toContain('89,000원');
    const noDate = result.posts.find((p) => p.externalId === 'a-203')!;
    expect(noDate.publishedAt).toBeNull();
    expect(noDate.discoveredAt).toBe(NOW.toISOString());
  });

  it(`[task:hotdeal-radar-phase1:T-04] fixture HTML 이 RawPost 를 채우고 상대 링크를 절대 주소로 바꾼다`, async () => {
    const url = 'https://board.example/hotdeal';
    const result = await htmlAdapter({ id: 'html-b', url, selectors: SELECTORS }).fetchLatest({
      http: fakeHttp({ [url]: fixture('list.html') }),
      now: NOW,
    });
    expect(result.posts).toHaveLength(2);
    expect(result.posts[0]).toMatchObject({
      source: 'html-b',
      externalId: 'https://board.example/deal/301',
      url: 'https://board.example/deal/301',
      purchaseUrl: 'https://shop.example/p/301',
      publishedAt: '2026-12-09T04:10:00.000Z',
      discoveredAt: NOW.toISOString(),
    });
    expect(result.posts[1]!.publishedAt).toBeNull();
  });
});

describe('parser drift', () => {
  async function collectHtml(page: string) {
    const url = 'https://board.example/hotdeal';
    const { ctx } = makeCtx({}, fakeHttp({ [url]: fixture(page) }));
    const summary = await collectSource(ctx, { id: 'html-b', adapter: htmlAdapter({ id: 'html-b', url, selectors: SELECTORS }) });
    return { ctx, summary };
  }

  it(`[task:hotdeal-radar-phase1:T-05] 목록이 비면 parser drift 로 기록하고 글·가격을 만들지 않는다`, async () => {
    const { ctx } = await collectHtml('list-drift.html');
    const source = ctx.db.prepare(`SELECT state FROM sources WHERE id = 'html-b'`).get() as { state: string };
    expect(source.state).toBe('parser_drift');
    expect(count(ctx, `SELECT count(*) n FROM posts`)).toBe(0);
    expect(count(ctx, `SELECT count(*) n FROM price_observations`)).toBe(0);
  });

  it(`[task:hotdeal-radar-phase1:T-05] 필수 필드 존재율이 떨어지면 parser drift 로 기록하고 0원 딜을 만들지 않는다`, async () => {
    const { ctx } = await collectHtml('list-partial.html');
    const source = ctx.db.prepare(`SELECT state FROM sources WHERE id = 'html-b'`).get() as { state: string };
    expect(source.state).toBe('parser_drift');
    expect(count(ctx, `SELECT count(*) n FROM deals`)).toBe(0);
    expect(count(ctx, `SELECT count(*) n FROM price_observations WHERE payable_amount <= 0`)).toBe(0);
  });

  it(`[task:hotdeal-radar-phase1:T-05] 빈 RSS 도 parser drift 로 기록한다`, async () => {
    const url = 'https://community.example/rss';
    const empty = '<?xml version="1.0"?><rss version="2.0"><channel><title>x</title></channel></rss>';
    const { ctx } = makeCtx({}, fakeHttp({ [url]: empty }));
    await collectSource(ctx, { id: 'rss-a', adapter: rssAdapter({ id: 'rss-a', url }) });
    const source = ctx.db.prepare(`SELECT state FROM sources WHERE id = 'rss-a'`).get() as { state: string };
    expect(source.state).toBe('parser_drift');
  });
});
