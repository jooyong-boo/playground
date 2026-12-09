import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { HttpClient, HttpOutcome } from '../src/http.js';
import { loadConfig } from '../src/config.js';
import { collectSource, runPendingJobs, type Ctx, type SourceDef } from '../src/pipeline.js';
import { LIVE_SOURCES, PPOMPPU_RSS, RULIWEB_RSS } from '../src/registry.js';
import { parseRss } from '../src/sources.js';
import { NOW, count, fixture, makeCtx, seedFixtureHistory } from './helpers.js';

const ruliweb = LIVE_SOURCES.find((def) => def.id === 'ruliweb')!;
const ppomppu = LIVE_SOURCES.find((def) => def.id === 'ppomppu')!;
const READ = 'https://bbs.ruliweb.com/market/board/1020/read/';

/** 요청 수를 세는 가짜 HTTP. 등록 안 된 주소는 실제 클라이언트처럼 403 을 blocked 로 답한다. */
function countingHttp(pages: Record<string, string>) {
  const get = vi.fn(async (url: string): Promise<HttpOutcome> => {
    const body = pages[url];
    return body === undefined
      ? { kind: 'blocked', reason: 'HTTP 403' }
      : { kind: 'ok', status: 200, body, finalUrl: url, contentType: 'text/html' };
  });
  return { get } satisfies HttpClient;
}

// 실제 fixture(real/*.xml)의 머리·꼬리와 항목 형식을 그대로 쓰고, 판정 사례용 제목만 작성한다.
function feedWith(file: string, items: string[]) {
  const real = fixture(file);
  return real.slice(0, real.indexOf('<item>')) + items.join('\n') + '\n</channel>\n</rss>\n';
}
const ruliwebItem = (no: number, title: string) => `<item>

<title>${title}</title>
<description><![CDATA[<img width="236" height="177" src="https://i1.ruliweb.com/thumb/26/12/09/${no}.webp">]]></description>
<category>생활용품</category>
<link>${READ}${no}</link>
<pubDate>Wed, 09 Dec 2026 13:20:00 +0900</pubDate>

</item>`;
const ppomppuItem = (no: number, title: string) => `<item>
<title>${title}</title>
<link>http://www.ppomppu.co.kr/zboard/view.php?id=ppomppu&amp;no=${no}</link>
<description>본문 요약</description>
<pubDate>Wed, 09 Dec 2026 04:20:00 GMT</pubDate>
<hits> [0|10|0|0]</hits>
</item>`;
const readPage = (buy: string) =>
  fixture('real/ruliweb-read.html').replace(/href="[^"]*"/, `href="https://web.ruliweb.com/link.php?ol=${encodeURIComponent(buy)}&bbs=1020"`);

async function step(ctx: Ctx, def: SourceDef) {
  await collectSource(ctx, def);
  await runPendingJobs(ctx);
}

function setup(env: Record<string, string> = {}) {
  const pages: Record<string, string> = {
    [RULIWEB_RSS]: fixture('real/ruliweb-rss.xml'),
    [PPOMPPU_RSS]: fixture('real/ppomppu-rss.xml'),
  };
  const http = countingHttp(pages);
  const made = makeCtx(env, http);
  return { ...made, pages, http };
}

const dealOf = (ctx: Ctx, url: string) =>
  ctx.db
    .prepare(
      `SELECT d.id, d.status, d.product_id, d.score, e.structured_value, ev.reasons,
              (SELECT reason FROM notification_outbox o WHERE o.deal_id = d.id) AS outbox_reason
       FROM deals d JOIN posts p ON p.id = d.post_id
       JOIN evidence e ON e.deal_id = d.id JOIN evaluations ev ON ev.deal_id = d.id
       WHERE p.original_url = ?`,
    )
    .get(url) as { id: number; status: string; product_id: number; score: number; structured_value: string; reasons: string; outbox_reason: string | null };

describe('실제 출처 어댑터', () => {
  it('[task:hotdeal-radar-sources:T-08] 루리웹 RSS 와 상세 페이지 fixture 로 제목·링크·게시 시각·가격 문구·구매 링크가 채워지고, 상세 요청은 새 글에만 간다', async () => {
    const { ctx, pages, http } = setup();
    const real = fixture('real/ruliweb-rss.xml');
    pages[RULIWEB_RSS] = real.replace(/<item>(?:(?!<\/item>)[\s\S])*read\/109737[\s\S]*?<\/item>/, '');
    pages[`${READ}109737`] = fixture('real/ruliweb-read.html');

    await collectSource(ctx, ruliweb);
    expect(http.get).toHaveBeenCalledTimes(1);
    expect(count(ctx, `SELECT count(*) n FROM posts WHERE source_id = 'ruliweb' AND purchase_url IS NOT NULL`)).toBe(0);

    pages[RULIWEB_RSS] = real;
    await collectSource(ctx, ruliweb);
    expect(http.get).toHaveBeenCalledTimes(3);
    expect(http.get.mock.calls.at(-1)![0]).toBe(`${READ}109737`);
    const post = ctx.db.prepare(`SELECT * FROM posts WHERE original_url = ?`).get(`${READ}109737`);
    expect(post).toMatchObject({
      title: '[지마켓] 코카콜라 490ml 24캔+ 코카콜라 달력 증정 (19,660원)',
      published_at: '2026-12-09T04:05:18.000Z',
      raw_price_text: expect.stringContaining('19,660원'),
      purchase_url: 'https://item.gmarket.co.kr/Item?goodscode=4895709296',
    });
  });

  it('[task:hotdeal-radar-sources:T-08] 구매 링크까지 채우는 허용 출처가 2개 미만이면 docs/sources.md 에 미달 사유가 있다', () => {
    const withPurchaseLink = LIVE_SOURCES.filter((def) => def.adapter.purchaseLink);
    expect(withPurchaseLink.map((def) => def.id)).toEqual(['ruliweb']);
    const doc = readFileSync(new URL('../docs/sources.md', import.meta.url), 'utf8');
    const section = doc.slice(doc.indexOf('## 미달 사유'));
    expect(doc).toContain('## 미달 사유');
    expect(section).toMatch(/뽐뿌[\s\S]*403/);
  });

  it('뽐뿌 RSS 는 제목·링크·게시 시각·가격 문구를 채우고, 잘린 설명 속 주소를 구매 링크로 쓰지 않는다', async () => {
    const body = feedWith('real/ppomppu-rss.xml', [
      fixture('real/ppomppu-rss.xml').match(/<item>(?:(?!<\/item>)[\s\S])*no=755212[\s\S]*?<\/item>/)![0],
      ppomppuItem(755300, '[G마켓] 상품 (9,900원/무료)').replace('본문 요약', '링크 https://m.gmarket.co.kr/n/showroom/181장바구니'),
    ]);
    const { posts } = (await ppomppu.adapter.fetchLatest({ http: countingHttp({ [PPOMPPU_RSS]: body }), now: NOW })) as { posts: ReturnType<typeof parseRss> };
    expect(posts[0]).toMatchObject({
      title: '[지마켓] 1++ 투뿔 한우 등심토시 외 7종 골라담기 (17,960원/무배)',
      url: 'http://www.ppomppu.co.kr/zboard/view.php?id=ppomppu&no=755212',
      publishedAt: '2026-12-09T06:44:36.000Z',
      rawPriceText: expect.stringContaining('17,960원'),
    });
    expect(posts.map((post) => post.purchaseUrl)).toEqual([null, null]);
  });

  it('상세 페이지가 429 면 남은 상세 요청을 멈추고 기다렸다가 다시 보고, 403 이면 출처를 끈다', async () => {
    const { ctx, pages, http, clock } = setup();
    await collectSource(ctx, ruliweb);
    pages[RULIWEB_RSS] = feedWith('real/ruliweb-rss.xml', [ruliwebItem(200001, '[쿠팡] 상품 (10,000원/무료)'), ruliwebItem(200002, '[쿠팡] 상품2 (10,000원/무료)')]);
    http.get.mockImplementationOnce(async () => ({ kind: 'ok', status: 200, body: pages[RULIWEB_RSS]!, finalUrl: RULIWEB_RSS }));
    http.get.mockImplementationOnce(async () => ({ kind: 'rate_limited', retryAfterMs: 60_000 }));
    const calls = http.get.mock.calls.length;
    expect(await collectSource(ctx, ruliweb)).toMatchObject({ status: 'rate_limited' });
    expect(http.get.mock.calls.length - calls).toBe(2);
    expect(count(ctx, `SELECT count(*) n FROM posts WHERE original_url LIKE '%/read/20000%'`)).toBe(0);

    clock.t = new Date(NOW.getTime() + 120_000);
    pages[`${READ}200001`] = readPage('https://www.coupang.com/vp/products/1');
    await collectSource(ctx, ruliweb);
    expect(ctx.db.prepare(`SELECT enabled, state FROM sources WHERE id = 'ruliweb'`).get()).toEqual({ enabled: 0, state: 'blocked' });
  });

  it('[task:hotdeal-radar-tuning:T-03] 기본 발송 기준 76점이라 독립 후기 없는 커뮤니티 정상 글이 승인되고, 문서 기본값도 76 이다', async () => {
    expect(loadConfig({}).ALERT_MIN_SCORE).toBe(76);
    const { ctx, pages } = setup();
    seedFixtureHistory(ctx);
    await step(ctx, ruliweb);
    pages[RULIWEB_RSS] = feedWith('real/ruliweb-rss.xml', [ruliwebItem(310001, '[쿠팡] 로지텍 MX Master 3S 무선 마우스 (79,000원/무료)')]);
    pages[`${READ}310001`] = readPage('https://www.coupang.com/vp/products/310001');
    await step(ctx, ruliweb);
    expect(dealOf(ctx, `${READ}310001`)).toMatchObject({ status: 'approved', outbox_reason: 'new', score: 76 });
    const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
    expect(read('../README.md')).toMatch(/ALERT_MIN_SCORE[^\n]*\| 76 \//);
    expect(read('../.env.example')).toContain('ALERT_MIN_SCORE=76');
    expect(read('../docs/spec.md')).toContain('ALERT_MIN_SCORE=76');
  });

  it('[task:hotdeal-radar-sources:T-09] 실제 출처 형식에서 정상·품절·종료·재입고·조건부 쿠폰·직구·타임딜이 1단계 규칙대로 판정된다', async () => {
    const { ctx, pages } = setup({ ALERT_MIN_SCORE: '80' }); // 1단계 발송 기준으로 판정 규칙을 본다
    seedFixtureHistory(ctx);
    await step(ctx, ruliweb);
    await step(ctx, ppomppu);
    const mouse = '로지텍 MX Master 3S 무선 마우스';
    const post = async (no: number, title: string) => {
      pages[RULIWEB_RSS] = feedWith('real/ruliweb-rss.xml', [ruliwebItem(no, title)]);
      pages[`${READ}${no}`] = readPage(`https://www.coupang.com/vp/products/${no}`);
      await step(ctx, ruliweb);
      return dealOf(ctx, `${READ}${no}`);
    };

    // 1단계 규칙: 독립 후기가 없는 커뮤니티 글은 최대 76점이라 후보함, 타임딜(+5)이면 발송 기준 80점을 넘는다.
    const normal = await post(300001, `[쿠팡] ${mouse} (79,000원/무료)`);
    expect(normal).toMatchObject({ status: 'candidate', outbox_reason: null });
    const timeDeal = await post(300002, `[쿠팡] ${mouse} 타임딜 (79,000원/무료)`);
    expect(timeDeal).toMatchObject({ status: 'approved', outbox_reason: 'new', product_id: normal.product_id });
    expect(timeDeal.score).toBe(normal.score + 5);
    const soldOut = await post(300003, `[쿠팡] ${mouse} 타임딜 품절 (69,000원/무료)`);
    const ended = await post(300004, `[쿠팡] ${mouse} 타임딜 종료 (69,000원/무료)`);
    expect([soldOut.outbox_reason, ended.outbox_reason]).toEqual([null, null]);
    const restock = await post(300005, `[쿠팡] ${mouse} 재입고 (79,000원/무료)`);
    expect(restock).toMatchObject({ status: 'approved', outbox_reason: 'restock' });

    const direct = await post(300006, '[알리] 로지텍 K380 블루투스 키보드 직구 (29,000원/무료)');
    expect(JSON.parse(direct.structured_value)).toMatchObject({ complete: false });
    expect(JSON.parse(direct.reasons)).toContain('no_comparable_price');
    expect(direct.outbox_reason).toBeNull();

    // 실제 뽐뿌 글: '최대혜택 120,993원' 은 조건부 혜택이라 결제액에서 빼지 않는다.
    pages[PPOMPPU_RSS] = fixture('real/ppomppu-rss.xml');
    const coupon = dealOf(ctx, 'http://www.ppomppu.co.kr/zboard/view.php?id=ppomppu&no=755211');
    expect(coupon).toBeUndefined(); // baseline 이라 평가하지 않았다
    pages[PPOMPPU_RSS] = feedWith('real/ppomppu-rss.xml', [
      fixture('real/ppomppu-rss.xml').match(/<item>(?:(?!<\/item>)[\s\S])*no=755211[\s\S]*?<\/item>/)![0].replace('755211', '855211'),
    ]);
    await step(ctx, ppomppu);
    const pampers = dealOf(ctx, 'http://www.ppomppu.co.kr/zboard/view.php?id=ppomppu&no=855211');
    expect(JSON.parse(pampers.structured_value)).toMatchObject({ payable: 144900 });

    expect(count(ctx, `SELECT count(*) n FROM notification_outbox`)).toBe(2);
  });

  it('[task:hotdeal-radar-sources:T-10] 루리웹과 뽐뿌에 함께 올라온 같은 딜은 한 제품으로 묶이고 알림은 1건이다', async () => {
    const { ctx, pages } = setup();
    seedFixtureHistory(ctx);
    pages[RULIWEB_RSS] = fixture('real/ruliweb-rss.xml').replace(/<item>(?:(?!<\/item>)[\s\S])*read\/109738[\s\S]*?<\/item>/, '');
    pages[PPOMPPU_RSS] = fixture('real/ppomppu-rss.xml').replace(/<item>(?:(?!<\/item>)[\s\S])*제너레이션[\s\S]*?<\/item>/, '');
    await step(ctx, ruliweb);
    await step(ctx, ppomppu);

    // 실제 교차 게시: 2026-12-09 두 출처에 같은 스팀 할인 글이 제목 형식만 달리해 올라왔다.
    pages[PPOMPPU_RSS] = fixture('real/ppomppu-rss.xml');
    pages[RULIWEB_RSS] = fixture('real/ruliweb-rss.xml');
    pages[`${READ}109738`] = readPage('https://store.steampowered.com/app/704270');
    await step(ctx, ppomppu);
    await step(ctx, ruliweb);
    const steamPp = ctx.db.prepare(`SELECT d.product_id FROM deals d JOIN posts p ON p.id = d.post_id WHERE p.title LIKE '%제너레이션 제로%' AND p.source_id = 'ppomppu'`).get();
    const steamRu = dealOf(ctx, `${READ}109738`);
    expect(steamPp).toEqual({ product_id: steamRu.product_id });

    // 알릴 만한 교차 게시: 뽐뿌(구매 링크 없음)가 먼저, 루리웹이 뒤에 올라와도 알림은 1건
    const ssd = '[쿠팡] 삼성 T7 포터블 SSD 1TB 타임딜';
    pages[PPOMPPU_RSS] = feedWith('real/ppomppu-rss.xml', [ppomppuItem(900001, `${ssd} (119,000원/무료배송)`)]);
    await step(ctx, ppomppu);
    pages[RULIWEB_RSS] = feedWith('real/ruliweb-rss.xml', [ruliwebItem(900002, `${ssd} (119,000원/무료)`)]);
    pages[`${READ}900002`] = readPage('https://www.coupang.com/vp/products/900002');
    await step(ctx, ruliweb);
    const ids = ctx.db.prepare(`SELECT DISTINCT d.product_id FROM deals d JOIN posts p ON p.id = d.post_id WHERE p.title LIKE '%T7%'`).all();
    expect(ids).toHaveLength(1);
    expect(count(ctx, `SELECT count(*) n FROM notification_outbox o JOIN posts p ON p.id = (SELECT post_id FROM deals WHERE id = o.deal_id) WHERE p.title LIKE '%T7%'`)).toBe(1);
  });
});
