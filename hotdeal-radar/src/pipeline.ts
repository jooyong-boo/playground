import type { Config } from './config.js';
import { tx, type Db } from './db.js';
import type { HttpClient } from './http.js';
import { claimJob, completeJob, enqueueJob, failJob } from './jobs.js';
import type { Logger } from './log.js';
import { canonicalUrl, normalizeTitle, type NormalizedTitle } from './normalize.js';
import { comparePriceHistory, computePrice, parsePriceText, type PriceComparison, type PriceResult } from './price.js';
import {
  RULES_VERSION,
  decideNotifyReason,
  evaluateCandidate,
  scoringConfig,
  type CandidateInput,
  type Evaluation,
  type MerchantTrust,
  type NotifyReason,
  type Track,
} from './scoring.js';
import { detectDrift, type FetchResult, type RawPost, type SourceAdapter } from './sources.js';
import { formatMessage, type Sender } from './telegram.js';

export interface Ctx {
  db: Db;
  config: Config;
  log: Logger;
  now: () => Date;
  http: HttpClient;
}

export interface SourceDef {
  id: string;
  intervalSeconds?: number;
  adapter: SourceAdapter;
}

const iso = (date: Date) => date.toISOString();
const later = (date: Date, ms: number) => new Date(date.getTime() + ms);
const JITTER = 0.15;
const MAX_BACKOFF_STEPS = 5;
const HISTORY_WINDOW_MS = 180 * 86_400_000;
// ponytail: 교차 게시된 같은 딜이 자기 가격과 비교되지 않게 최근 하루 관측은 뺀다. 딜 그룹 id 가 생기면 그걸로 바꾼다.
const HISTORY_EXCLUDE_RECENT_MS = 86_400_000;
const JOB_LEASE_MS = 60_000;
const MAX_SEND_ATTEMPTS = 3;
const EXCERPT_MAX = 200;

// ---------------------------------------------------------------- 수집

interface SourceRow {
  id: string;
  enabled: number;
  interval_seconds: number;
  etag: string | null;
  last_modified: string | null;
  baselined_at: string | null;
  fail_count: number;
  next_run_at: string | null;
}

export function sourceRow(ctx: Ctx, def: SourceDef): SourceRow {
  const interval = def.intervalSeconds ?? ctx.config.DEFAULT_POLL_INTERVAL_SECONDS;
  ctx.db.prepare(`INSERT OR IGNORE INTO sources (id, interval_seconds) VALUES (?, ?)`).run(def.id, interval);
  return ctx.db.prepare(`SELECT * FROM sources WHERE id = ?`).get(def.id) as unknown as SourceRow;
}

const jittered = (seconds: number) => seconds * 1000 * (1 - JITTER + Math.random() * JITTER * 2);

export interface CollectSummary {
  status: FetchResult['status'] | 'disabled' | 'parser_drift';
  inserted: number;
  baseline: boolean;
}

export async function collectSource(ctx: Ctx, def: SourceDef): Promise<CollectSummary> {
  const source = sourceRow(ctx, def);
  if (!source.enabled) return { status: 'disabled', inserted: 0, baseline: false };
  const now = ctx.now();
  let result: FetchResult;
  try {
    result = await def.adapter.fetchLatest({ http: ctx.http, etag: source.etag, lastModified: source.last_modified, now });
  } catch (error) {
    result = { status: 'error', posts: [], error: (error as Error).message };
  }
  const baseline = source.baselined_at === null;
  if (result.status === 'ok' && !baseline) result = await withPurchaseLinks(ctx, def, result);
  const update = (fields: Record<string, string | number | null>) => {
    const keys = Object.keys(fields);
    ctx.db
      .prepare(`UPDATE sources SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
      .run(...keys.map((k) => fields[k]!), def.id);
  };
  const healthy = { state: 'ok', fail_count: 0, last_error: null, last_success_at: iso(now) };
  const nextRun = iso(later(now, jittered(source.interval_seconds)));

  switch (result.status) {
    case 'not_modified':
      update({ ...healthy, next_run_at: nextRun });
      return { status: 'not_modified', inserted: 0, baseline: false };
    case 'rate_limited':
      update({ state: 'rate_limited', last_error: 'HTTP 429', next_run_at: iso(later(now, result.retryAfterMs)) });
      ctx.log.warn({ source: def.id, retryAfterMs: result.retryAfterMs }, '429 — Retry-After 만큼 쉰다');
      return { status: 'rate_limited', inserted: 0, baseline: false };
    case 'blocked':
      // 접근 제한은 우회하지 않는다. 사람이 다시 확인해 켤 때까지 끈다.
      update({ enabled: 0, state: 'blocked', last_error: result.error });
      ctx.log.error({ source: def.id, reason: result.error }, '접근 제한 — 소스를 비활성화했다');
      return { status: 'blocked', inserted: 0, baseline: false };
    case 'refused':
    case 'error': {
      const fails = source.fail_count + 1;
      const backoff = source.interval_seconds * 1000 * 2 ** Math.min(fails, MAX_BACKOFF_STEPS);
      update({ state: 'error', fail_count: fails, last_error: result.error, next_run_at: iso(later(now, backoff)) });
      ctx.log.warn({ source: def.id, error: result.error, fails }, '수집 실패');
      return { status: result.status, inserted: 0, baseline: false };
    }
    case 'ok':
      break;
  }

  const drift = detectDrift(result.posts);
  if (drift) {
    update({ state: 'parser_drift', last_error: drift, next_run_at: nextRun });
    ctx.log.error({ source: def.id, drift }, 'parser drift — 이번 결과는 버린다');
    return { status: 'parser_drift', inserted: 0, baseline: false };
  }

  const inserted = tx(ctx.db, () => {
    let count = 0;
    for (const post of result.posts) if (insertPost(ctx, post, baseline, now)) count += 1;
    update({
      ...healthy,
      next_run_at: nextRun,
      etag: result.etag ?? null,
      last_modified: result.lastModified ?? null,
      baselined_at: source.baselined_at ?? iso(now),
    });
    return count;
  });
  ctx.log.info({ source: def.id, inserted, baseline }, baseline ? 'baseline 등록' : '수집');
  return { status: 'ok', inserted, baseline };
}

/**
 * 구매 링크가 없는 새 글만 상세 페이지를 읽는다(이미 저장된 글·baseline 은 요청하지 않는다).
 * 상세가 429·차단이면 남은 요청을 멈추고 그 결과를 출처 결과로 돌려준다. 이번 목록은 저장하지 않아 다음 주기에 다시 본다.
 */
async function withPurchaseLinks(ctx: Ctx, def: SourceDef, result: Extract<FetchResult, { status: 'ok' }>): Promise<FetchResult> {
  const lookup = def.adapter.purchaseLink?.bind(def.adapter);
  if (!lookup) return result;
  const posts = result.posts;
  const known = ctx.db.prepare(`SELECT 1 FROM posts WHERE source_id = ? AND external_id = ?`);
  const filled: RawPost[] = [];
  for (const post of posts) {
    if (post.purchaseUrl || known.get(post.source, post.externalId)) {
      filled.push(post);
      continue;
    }
    const found = await lookup(post, ctx.http).catch((error: Error) => {
      ctx.log.warn({ source: def.id, url: post.url, error: error.message }, '구매 링크 조회 실패');
      return { url: null };
    });
    if ('status' in found) return found;
    filled.push({ ...post, purchaseUrl: found.url });
  }
  return { ...result, posts: filled };
}

function insertPost(ctx: Ctx, post: RawPost, baseline: boolean, now: Date): boolean {
  if (!post.title || !post.url) return false;
  const result = ctx.db
    .prepare(
      `INSERT OR IGNORE INTO posts
         (source_id, external_id, canonical_url, original_url, purchase_url, title, raw_price_text, published_at, discovered_at, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      post.source,
      post.externalId,
      canonicalUrl(post.url),
      post.url,
      post.purchaseUrl ? canonicalUrl(post.purchaseUrl) : null,
      post.title,
      post.rawPriceText,
      post.publishedAt,
      post.discoveredAt,
      baseline ? 'baseline' : 'new',
    );
  if (result.changes !== 1) return false;
  if (!baseline) enqueueJob(ctx.db, 'evaluate', Number(result.lastInsertRowid), now);
  return true;
}

// ---------------------------------------------------------------- 평가

export function upsertProduct(db: Db, norm: NormalizedTitle): number {
  db.prepare(
    `INSERT INTO products (product_key, model, condition, origin, unit_quantity, capacity)
     VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(product_key) DO NOTHING`,
  ).run(norm.productKey, norm.name, norm.condition, norm.origin, norm.bundleQuantity, norm.capacity);
  return Number((db.prepare(`SELECT id FROM products WHERE product_key = ?`).get(norm.productKey) as { id: number }).id);
}

interface PostRow {
  id: number;
  title: string;
  original_url: string;
  purchase_url: string | null;
  raw_price_text: string | null;
  published_at: string | null;
  discovered_at: string;
  status: string;
}

const CATEGORY_FIT =
  /마우스|키보드|모니터|ssd|hdd|nvme|그래픽카드|메모리|공유기|충전기|보조배터리|이어폰|헤드폰|스피커|청소기|공기청정기|가습기|제습기|선풍기|면도기|칫솔|스마트|플러그|전구|조명|공구|드릴|패딩|자켓|등산|캠핑|텀블러|휴지|세제/i;
const DISCOVERY_HINT = /신박|아이디어|꿀템|생활\s?편의/;
const OFFICIAL = /공식/;
const KNOWN_MERCHANT = /쿠팡|11번가|g마켓|지마켓|옥션|네이버|ssg|롯데|하이마트|컴퓨존|아마존|알리/i;

function merchantTrust(norm: NormalizedTitle): MerchantTrust {
  const merchant = norm.merchant ?? '';
  if (OFFICIAL.test(merchant)) return 'official';
  return KNOWN_MERCHANT.test(merchant) ? 'known' : 'unknown';
}

function lastNotification(db: Db, productId: number) {
  const row = db
    .prepare(
      `SELECT id, deal_id, payable_amount FROM notification_outbox
       WHERE product_id = ? AND state NOT IN ('failed', 'expired') ORDER BY id DESC LIMIT 1`,
    )
    .get(productId) as { id: number; deal_id: number; payable_amount: number } | undefined;
  if (!row) return { last: null, outOfStockSinceLast: false };
  const outOfStock = db
    .prepare(`SELECT 1 FROM deals WHERE product_id = ? AND id > ? AND availability = 'out_of_stock' LIMIT 1`)
    .get(productId, row.deal_id);
  return { last: { payable: row.payable_amount, outboxId: row.id }, outOfStockSinceLast: outOfStock !== undefined };
}

interface Assessment {
  input: CandidateInput;
  evaluation: Evaluation;
  price: PriceResult | null;
  shipping: number | null;
  comparison: PriceComparison | null;
}

function assess(ctx: Ctx, post: PostRow, norm: NormalizedTitle, productId: number, now: Date): Assessment {
  const parsed = parsePriceText(post.raw_price_text ?? post.title, norm.origin);
  const price = parsed ? computePrice(parsed) : null;
  const history = (
    ctx.db
      .prepare(`SELECT payable_amount FROM price_observations WHERE product_id = ? AND observed_at >= ? AND observed_at < ?`)
      .all(productId, iso(later(now, -HISTORY_WINDOW_MS)), iso(later(now, -HISTORY_EXCLUDE_RECENT_MS))) as { payable_amount: number }[]
  ).map((row) => row.payable_amount);
  const comparison = price ? comparePriceHistory(price, history) : null;
  const { last, outOfStockSinceLast } = lastNotification(ctx.db, productId);
  const cfg = scoringConfig(ctx.config);
  const notifyReason: NotifyReason | null = price
    ? decideNotifyReason({ last, outOfStockSinceLast, payable: price.payable, availability: norm.availability }, cfg)
    : last ? null : 'new';
  const priceComparable = comparison?.dropVsMinPct != null;
  const track: Track = !priceComparable && DISCOVERY_HINT.test(post.title) ? 'discovery' : 'price';
  const categoryFit = CATEGORY_FIT.test(post.title) ? 1 : 0.5;
  const trust = merchantTrust(norm);
  const input: CandidateInput = {
    notifyReason,
    title: post.title,
    purchaseUrl: post.purchase_url,
    sourceUrl: post.original_url,
    payable: price?.payable ?? null,
    availability: norm.availability,
    fakeDiscount:
      norm.claimedDiscountPct !== null && comparison?.median != null && price !== null && price.payable >= comparison.median,
    track,
    priceComparable,
    // 규칙만으로는 독립 후기·차별성을 확인할 수 없다. 발견형은 4단계 AI·후기 근거가 붙어야 통과한다.
    discoveryEvidence: false,
    price: {
      dropVsMinPct: comparison?.dropVsMinPct ?? null,
      dropVsMedianPct: comparison?.dropVsMedianPct ?? null,
      evidence: price ? 'community' : 'title',
      categoryFit,
      independentReviews: 0,
      merchantTrust: trust,
      urgent: norm.urgent,
    },
    discovery: {
      differentiation: DISCOVERY_HINT.test(post.title) ? 0.5 : 0,
      problemSolving: categoryFit,
      value: price ? 0.5 : 0,
      independentReviews: 0,
      merchantTrust: trust,
    },
  };
  return {
    input,
    evaluation: evaluateCandidate(input, cfg),
    price,
    shipping: parsed?.shipping ?? null,
    comparison,
  };
}

const DEAL_STATUS: Record<Evaluation['decision'], string> = { send: 'approved', candidate: 'candidate', rejected: 'rejected' };

export function evaluatePost(ctx: Ctx, postId: number): void {
  const post = ctx.db.prepare(`SELECT * FROM posts WHERE id = ?`).get(postId) as PostRow | undefined;
  if (!post || post.status !== 'new') return;
  const now = ctx.now();
  const norm = normalizeTitle(post.title);

  tx(ctx.db, () => {
    const productId = upsertProduct(ctx.db, norm);
    const { input, evaluation, price, shipping, comparison } = assess(ctx, post, norm, productId, now);
    const status = evaluation.reasons.includes('not_new') ? 'duplicate' : DEAL_STATUS[evaluation.decision];
    const dealId = Number(
      ctx.db
        .prepare(
          `INSERT INTO deals (product_id, post_id, merchant, purchase_url, availability, discovered_at, verified_at, score, track, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(productId, post.id, norm.merchant, post.purchase_url, norm.availability, post.discovered_at, iso(now), evaluation.score, input.track, status)
        .lastInsertRowid,
    );
    const evidenceId = Number(
      ctx.db
        .prepare(
          `INSERT INTO evidence (deal_id, kind, source_url, observed_at, confidence, excerpt, structured_value)
           VALUES (?, 'community_post', ?, ?, 0.6, ?, ?)`,
        )
        .run(dealId, post.original_url, iso(now), (post.raw_price_text ?? '').slice(0, EXCERPT_MAX), JSON.stringify(price))
        .lastInsertRowid,
    );
    // 같은 조건 비교만 하도록 배송비·세금이 확정되고 실제로 살 수 있던 정상 가격만 이력에 넣는다.
    const comparable = price !== null && price.complete && !input.fakeDiscount && !['out_of_stock', 'expired'].includes(norm.availability);
    if (price && comparable) {
      ctx.db
        .prepare(
          `INSERT INTO price_observations (deal_id, product_id, payable_amount, landed_amount, shipping, cashback, conditions, observed_at, evidence_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(dealId, productId, price.payable, price.payable, shipping, price.payable - price.effective, JSON.stringify({ complete: price.complete, bundle: price.bundleQuantity }), iso(now), evidenceId);
    }
    ctx.db
      .prepare(
        `INSERT INTO evaluations (deal_id, rules_version, score, decision, reasons, evidence_ids, evaluated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(dealId, RULES_VERSION, evaluation.score, evaluation.decision, JSON.stringify(evaluation.reasons), JSON.stringify([evidenceId]), iso(now));

    if (evaluation.decision === 'send' && price && input.notifyReason && post.purchase_url) {
      const message = formatMessage({
        track: input.track,
        reason: input.notifyReason,
        title: post.title,
        payable: price.payable,
        shipping,
        purchaseUrl: post.purchase_url,
        sourceUrl: post.original_url,
        historyLabel: comparison?.label ?? '과거 가격 비교: 미확인',
        score: evaluation.score,
        notes: evaluation.notes,
        publishedAt: post.published_at,
        discoveredAt: post.discovered_at,
        verifiedAt: iso(now),
      });
      const queued = ctx.db
        .prepare(
          `INSERT OR IGNORE INTO notification_outbox
             (deal_id, product_id, reason, payable_amount, idempotency_key, message, state, created_at, next_attempt_at)
           VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
        )
        .run(dealId, productId, input.notifyReason, price.payable, `deal:${dealId}:${input.notifyReason}`, message, iso(now), iso(now));
      // outbox 에 못 들어갔으면 승인으로 남기지 않는다(알림 없이 approved 가 되는 것을 막는다).
      if (queued.changes !== 1) ctx.db.prepare(`UPDATE deals SET status = 'duplicate' WHERE id = ?`).run(dealId);
    }
    ctx.db.prepare(`UPDATE posts SET status = 'evaluated' WHERE id = ?`).run(post.id);
  });
}

export async function runPendingJobs(ctx: Ctx, shouldStop: () => boolean = () => false): Promise<number> {
  let processed = 0;
  while (!shouldStop()) {
    const now = ctx.now();
    const job = claimJob(ctx.db, now, JOB_LEASE_MS);
    if (!job) break;
    try {
      if (job.type === 'evaluate') evaluatePost(ctx, job.entityId);
      completeJob(ctx.db, job.id);
    } catch (error) {
      failJob(ctx.db, job, (error as Error).message, now);
      ctx.log.error({ jobId: job.id, error }, '작업 실패');
    }
    processed += 1;
  }
  return processed;
}

// ---------------------------------------------------------------- 전송

interface OutboxRow {
  id: number;
  message: string;
  attempts: number;
}

/** 이전 프로세스가 보내던 중 끊긴 알림은 실제로 갔는지 알 수 없으니 다시 보내지 않는다. */
export function recoverOutbox(ctx: Ctx): void {
  ctx.db.prepare(`UPDATE notification_outbox SET state = 'delivery_unknown', last_error = '전송 중 프로세스 종료' WHERE state = 'sending'`).run();
}

/** preview: 대기 알림을 보여 주기만 하고 상태는 바꾸지 않는다(dry-run CLI 가 live 대기 알림을 삼키지 않게). */
export async function processOutbox(
  ctx: Ctx,
  sender: Sender,
  options: { preview?: boolean } = {},
): Promise<Record<string, number>> {
  const now = ctx.now();
  const staleBefore = iso(new Date(now.getTime() - ctx.config.OUTBOX_MAX_AGE_MINUTES * 60_000));
  if (!options.preview) {
    const expired = ctx.db
      .prepare(`UPDATE notification_outbox SET state = 'expired' WHERE state = 'pending' AND created_at < ?`)
      .run(staleBefore);
    if (expired.changes > 0) ctx.log.info({ expired: expired.changes }, '오래된 알림은 보내지 않음');
  }
  const rows = ctx.db
    .prepare(
      `SELECT id, message, attempts FROM notification_outbox
       WHERE state = 'pending' AND created_at >= ? AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY id`,
    )
    .all(staleBefore, iso(now)) as unknown as OutboxRow[];
  const counts: Record<string, number> = {};
  if (options.preview) {
    for (const row of rows) await sender.send(row.message);
    return { preview: rows.length };
  }
  for (const row of rows) {
    const claimed = ctx.db
      .prepare(`UPDATE notification_outbox SET state = 'sending', attempts = attempts + 1 WHERE id = ? AND state = 'pending'`)
      .run(row.id);
    if (claimed.changes !== 1) continue;
    const attempts = row.attempts + 1;
    const outcome = await sender.send(row.message).catch((error: Error) => ({ kind: 'unknown' as const, error: error.message }));
    const set = (fields: Record<string, string | number | null>) => {
      const keys = Object.keys(fields);
      ctx.db
        .prepare(`UPDATE notification_outbox SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
        .run(...keys.map((k) => fields[k]!), row.id);
    };
    switch (outcome.kind) {
      case 'sent':
        set({ state: 'sent', telegram_message_id: outcome.messageId, sent_at: iso(now), last_error: null });
        break;
      case 'dry_run':
        set({ state: 'dry_run', sent_at: iso(now) });
        break;
      case 'retry':
        set({
          state: attempts >= MAX_SEND_ATTEMPTS ? 'failed' : 'pending',
          next_attempt_at: iso(later(now, outcome.retryAfterMs)),
          last_error: outcome.error,
        });
        break;
      case 'failed':
        set({ state: 'failed', last_error: outcome.error });
        break;
      case 'unknown':
        set({ state: 'delivery_unknown', last_error: outcome.error });
        ctx.log.warn({ outboxId: row.id, error: outcome.error }, '전송 여부 불명 — 다시 보내지 않는다');
        break;
    }
    counts[outcome.kind] = (counts[outcome.kind] ?? 0) + 1;
  }
  return counts;
}
