import { describe, expect, it, vi } from 'vitest';
import { collectSource, processOutbox, recoverOutbox, runPendingJobs, type Ctx } from '../src/pipeline.js';
import { rssAdapter } from '../src/sources.js';
import { createTelegramSender, escapeHtml, formatMessage } from '../src/telegram.js';
import { NOW, count, fakeHttp, fixture, makeCtx, seedFixtureHistory } from './helpers.js';

describe('메시지 형식', () => {
  it(`[task:hotdeal-radar-phase1:T-18] 외부 문자열을 HTML escape 하고 가격·구매 링크가 맨 위, 시각은 KST 로 보여 준다`, () => {
    expect(escapeHtml(`<b>"A&B"</b>`)).toBe('&lt;b&gt;&quot;A&amp;B&quot;&lt;/b&gt;');
    const text = formatMessage({
      track: 'price',
      reason: 'new',
      title: '<script>alert(1)</script> 마우스 & 패드',
      payable: 39_900,
      shipping: 0,
      purchaseUrl: 'https://shop.example/p?a=1&b=<2>',
      sourceUrl: 'https://community.example/deal/1',
      historyLabel: '확인된 가격 중 최저 49,900원 대비 -20.0% (표본 2건)',
      score: 82,
      notes: ['실사용 후기 부족'],
      publishedAt: '2026-12-09T04:21:00.000Z',
      discoveredAt: '2026-12-09T04:22:00.000Z',
      verifiedAt: '2026-12-09T04:23:00.000Z',
    });
    const lines = text.split('\n');
    expect(lines[0]).toContain('39,900원');
    expect(lines[0]).toContain('핫딜');
    expect(lines[1]).toContain('구매: https://shop.example/p?a=1&amp;b=&lt;2&gt;');
    expect(text).not.toContain('<script>');
    expect(text).toContain('&lt;script&gt;');
    expect(text).toContain('마우스 &amp; 패드');
    expect(text).toContain('게시 13:21 · 발견 13:22 · 검증 13:23 (KST)');
  });
});

function telegramResponse(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

function insertOutbox(ctx: Ctx, key: string) {
  ctx.db.exec(`
    INSERT OR IGNORE INTO sources (id, interval_seconds) VALUES ('rss-a', 300);
    INSERT OR IGNORE INTO posts (id, source_id, external_id, title, discovered_at, status)
      VALUES (1, 'rss-a', 'x1', '글', '${NOW.toISOString()}', 'new');
    INSERT OR IGNORE INTO deals (id, post_id, availability, discovered_at, status)
      VALUES (1, 1, 'unknown', '${NOW.toISOString()}', 'approved');
  `);
  ctx.db
    .prepare(
      `INSERT OR IGNORE INTO notification_outbox (deal_id, reason, payable_amount, idempotency_key, message, state, created_at, next_attempt_at)
       VALUES (1, 'new', 1000, ?, '메시지', 'pending', ?, ?)`,
    )
    .run(key, NOW.toISOString(), NOW.toISOString());
}

const outbox = (ctx: Ctx) =>
  ctx.db.prepare(`SELECT * FROM notification_outbox ORDER BY id`).all() as Record<string, unknown>[];

function telegram(fetchImpl: typeof fetch) {
  return createTelegramSender({ token: '1:abc', chatId: '5', timeoutMs: 1000, fetchImpl });
}

describe('outbox', () => {
  it(`[task:hotdeal-radar-phase1:T-19] 성공하면 message_id 를 저장하고, 같은 idempotency_key 로는 두 번 보내지 않는다`, async () => {
    const { ctx } = makeCtx();
    insertOutbox(ctx, 'k1');
    insertOutbox(ctx, 'k1');
    const fetchImpl = vi.fn<typeof fetch>(async () => telegramResponse({ ok: true, result: { message_id: 42 } }));
    await processOutbox(ctx, telegram(fetchImpl));
    await processOutbox(ctx, telegram(fetchImpl));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(outbox(ctx)).toHaveLength(1);
    expect(outbox(ctx)[0]).toMatchObject({ state: 'sent', telegram_message_id: 42, sent_at: NOW.toISOString() });
  });

  it(`[task:hotdeal-radar-phase1:T-19] 429 는 retry_after 를 지키며 제한 횟수만 재시도한다`, async () => {
    const { ctx, clock } = makeCtx();
    insertOutbox(ctx, 'k1');
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      telegramResponse({ ok: false, error_code: 429, parameters: { retry_after: 5 } }),
    );
    const sender = telegram(fetchImpl);
    await processOutbox(ctx, sender);
    expect(outbox(ctx)[0]).toMatchObject({ state: 'pending', attempts: 1 });
    expect(outbox(ctx)[0]!.next_attempt_at).toBe(new Date(NOW.getTime() + 5000).toISOString());
    await processOutbox(ctx, sender);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 5; i += 1) {
      clock.t = new Date(clock.t.getTime() + 6000);
      await processOutbox(ctx, sender);
    }
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(outbox(ctx)[0]).toMatchObject({ state: 'failed', attempts: 3 });
  });

  it(`[task:hotdeal-radar-phase1:T-19] 전송 여부가 불명확하면 delivery_unknown 으로 남기고 다시 보내지 않는다`, async () => {
    const { ctx } = makeCtx();
    insertOutbox(ctx, 'k1');
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    });
    await processOutbox(ctx, telegram(fetchImpl));
    await processOutbox(ctx, telegram(fetchImpl));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(outbox(ctx)[0]).toMatchObject({ state: 'delivery_unknown' });

    insertOutbox(ctx, 'k2');
    ctx.db.prepare(`UPDATE notification_outbox SET state = 'sending' WHERE idempotency_key = 'k2'`).run();
    recoverOutbox(ctx);
    expect(outbox(ctx)[1]).toMatchObject({ state: 'delivery_unknown' });
  });

  it(`[task:hotdeal-radar-phase1:T-19] 승인과 outbox 생성은 한 트랜잭션이라 outbox 를 못 만들면 승인도 남지 않는다`, async () => {
    const url = 'https://community.example/rss';
    const pages = { [url]: fixture('feed-baseline.xml') };
    const { ctx } = makeCtx({ ALERT_MIN_SCORE: '80' }, fakeHttp(pages)); // 1단계 fixture 는 80점 기준에서 승인 1건
    seedFixtureHistory(ctx);
    const def = { id: 'rss-a', adapter: rssAdapter({ id: 'rss-a', url }) };
    await collectSource(ctx, def);
    pages[url] = fixture('feed-new.xml');
    await collectSource(ctx, def);
    ctx.db.exec(`CREATE TRIGGER fail_outbox BEFORE INSERT ON notification_outbox BEGIN SELECT RAISE(ABORT, 'outbox 실패'); END;`);
    await runPendingJobs(ctx);
    expect(count(ctx, `SELECT count(*) n FROM deals WHERE status = 'approved'`)).toBe(0);
    expect(count(ctx, `SELECT count(*) n FROM jobs WHERE last_error LIKE '%outbox 실패%'`)).toBe(1);
  });
});
