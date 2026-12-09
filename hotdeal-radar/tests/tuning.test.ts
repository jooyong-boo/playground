import { describe, expect, it, vi } from 'vitest';
import { collectSource, processOutbox, runPendingJobs, type SourceDef } from '../src/pipeline.js';
import { rssAdapter } from '../src/sources.js';
import type { Sender } from '../src/telegram.js';
import { NOW, fakeHttp, fixture, makeCtx, seedFixtureHistory } from './helpers.js';

const RSS_URL = 'https://community.example/rss';
const rss: SourceDef = { id: 'rss-a', adapter: rssAdapter({ id: 'rss-a', url: RSS_URL }) };
const MINUTE = 60_000;

async function oneQueuedAlert() {
  const pages: Record<string, string> = { [RSS_URL]: fixture('feed-baseline.xml') };
  const made = makeCtx({}, fakeHttp(pages));
  seedFixtureHistory(made.ctx);
  await collectSource(made.ctx, rss);
  pages[RSS_URL] = fixture('feed-new.xml');
  await collectSource(made.ctx, rss);
  await runPendingJobs(made.ctx);
  const states = () => (made.ctx.db.prepare(`SELECT state FROM notification_outbox ORDER BY id`).all() as { state: string }[]).map((r) => r.state);
  expect(states().length).toBeGreaterThan(0);
  expect(new Set(states())).toEqual(new Set(['pending']));
  const sender = { send: vi.fn<Sender['send']>(async () => ({ kind: 'dry_run' as const })) };
  const at = (minutes: number) => (made.clock.t = new Date(NOW.getTime() + minutes * MINUTE));
  return { ...made, pages, sender, states, at };
}

describe('늦은 알림 정리', () => {
  it('[task:hotdeal-radar-tuning:T-01] 만든 지 180분이 지난 pending 알림은 보내지 않고 expired 로 바꾸고, 그 안의 알림은 보낸다', async () => {
    const late = await oneQueuedAlert();
    late.at(181);
    await processOutbox(late.ctx, late.sender);
    expect(late.sender.send).not.toHaveBeenCalled();
    expect(new Set(late.states())).toEqual(new Set(['expired']));

    const fresh = await oneQueuedAlert();
    fresh.at(179);
    await processOutbox(fresh.ctx, fresh.sender);
    expect(fresh.sender.send).toHaveBeenCalled();
    expect(new Set(fresh.states())).toEqual(new Set(['dry_run']));

    const custom = await oneQueuedAlert();
    custom.ctx = { ...custom.ctx, config: { ...custom.ctx.config, OUTBOX_MAX_AGE_MINUTES: 30 } as typeof custom.ctx.config };
    custom.at(31);
    await processOutbox(custom.ctx, custom.sender);
    expect(custom.sender.send).not.toHaveBeenCalled();
    expect(new Set(custom.states())).toEqual(new Set(['expired']));
  });

  it('만료된 알림은 받은 알림이 아니라서 같은 제품·같은 가격의 새 글을 막지 않는다', async () => {
    const late = await oneQueuedAlert();
    late.at(181);
    await processOutbox(late.ctx, late.sender);
    late.pages[RSS_URL] = fixture('feed-new.xml').replace(
      '<item><guid>a-201</guid>',
      '<item><guid>a-301</guid><title>[쿠팡] 로지텍 MX Master 3S 무선 마우스 타임딜 (89,000원/무료)</title><link>https://community.example/deal/301</link><description>구매 https://shop.example/p/201?itemId=7</description><pubDate>Wed, 09 Dec 2026 07:21:00 GMT</pubDate></item><item><guid>a-201</guid>',
    );
    await collectSource(late.ctx, rss);
    await runPendingJobs(late.ctx);
    const fresh = late.ctx.db.prepare(`SELECT reason, state FROM notification_outbox WHERE state = 'pending'`).all();
    expect(fresh).toEqual([{ reason: 'new', state: 'pending' }]);
  });

  it('[task:hotdeal-radar-tuning:T-02] dry-run 미리보기는 오래된 알림을 보여 주지 않고 상태도 바꾸지 않는다', async () => {
    const late = await oneQueuedAlert();
    late.at(181);
    await processOutbox(late.ctx, late.sender, { preview: true });
    expect(late.sender.send).not.toHaveBeenCalled();
    expect(new Set(late.states())).toEqual(new Set(['pending']));

    const fresh = await oneQueuedAlert();
    fresh.at(179);
    await processOutbox(fresh.ctx, fresh.sender, { preview: true });
    expect(fresh.sender.send).toHaveBeenCalled();
    expect(new Set(fresh.states())).toEqual(new Set(['pending']));
  });
});
