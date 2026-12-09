import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolveDeliveryMode, type Config } from './config.js';
import { openDb } from './db.js';
import { createHttpClient, type HttpClient } from './http.js';
import { releaseRunningJobs } from './jobs.js';
import type { Logger } from './log.js';
import { collectSource, processOutbox, recoverOutbox, runPendingJobs, type Ctx, type SourceDef } from './pipeline.js';
import { createDryRunSender, createTelegramSender, type Sender } from './telegram.js';

const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;

export interface AppOptions {
  config: Config;
  log: Logger;
  sources: SourceDef[];
  sender?: Sender;
  http?: HttpClient;
  now?: () => Date;
  /** preview: 대기 알림을 보여 주기만 하고 소비하지 않는다(collect:once dry-run) */
  outboxMode?: 'consume' | 'preview';
}

export interface App {
  ctx: Ctx;
  /** force: 다음 실행 시각과 상관없이 켜진 소스를 모두 수집한다(collect:once) */
  runCycle(options?: { force?: boolean }): Promise<void>;
  start(options?: { schedule?: boolean }): Promise<{ host: string; port: number }>;
  stop(): Promise<void>;
}

const TICK_MS = 1000;

export function createSender(config: Config, live: boolean, log: Logger): Sender {
  if (resolveDeliveryMode(config, live) === 'dry_run') {
    return createDryRunSender((text) => log.info({ text }, 'dry-run 알림 (전송하지 않음)'));
  }
  return createTelegramSender({
    token: config.TELEGRAM_BOT_TOKEN!,
    chatId: config.TELEGRAM_CHAT_ID!,
    timeoutMs: config.HTTP_TIMEOUT_MS,
  });
}

async function eachLimited<T>(
  items: T[],
  limit: number,
  shouldStop: () => boolean,
  task: (item: T) => Promise<unknown>,
): Promise<void> {
  const queue = [...items];
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (!shouldStop()) {
      const item = queue.shift();
      if (item === undefined) return;
      await task(item);
    }
  });
  await Promise.all(workers);
}

export function createApp(options: AppOptions): App {
  const { config, log } = options;
  const ctx: Ctx = {
    db: openDb(config.DATABASE_PATH),
    config,
    log,
    now: options.now ?? (() => new Date()),
    http:
      options.http ??
      createHttpClient({ timeoutMs: config.HTTP_TIMEOUT_MS, maxBytes: config.HTTP_MAX_BYTES, maxPerHost: config.MAX_PER_HOST_CONCURRENCY }),
  };
  recoverOutbox(ctx);
  const sender = options.sender ?? createSender(config, !config.DRY_RUN, log);
  let stopping = false;
  let closed = false;
  let current: Promise<void> | null = null;
  let timer: NodeJS.Timeout | null = null;
  let server: Server | null = null;

  function due(def: SourceDef, force: boolean): boolean {
    const row = ctx.db.prepare(`SELECT enabled, state, next_run_at FROM sources WHERE id = ?`).get(def.id) as
      | { enabled: number; state: string; next_run_at: string | null }
      | undefined;
    if (!row) return true;
    if (!row.enabled) return false;
    const waiting = row.next_run_at !== null && row.next_run_at > ctx.now().toISOString();
    // force 여도 429·오류 백오프 중인 출처는 기다린다.
    if (force) return !(waiting && (row.state === 'rate_limited' || row.state === 'error'));
    return !waiting;
  }

  async function cycle(force: boolean): Promise<void> {
    const dueSources = options.sources.filter((def) => due(def, force));
    await eachLimited(dueSources, config.MAX_SOURCE_CONCURRENCY, () => stopping, (def) => collectSource(ctx, def));
    if (stopping) return;
    await runPendingJobs(ctx, () => stopping);
    if (stopping) return;
    await processOutbox(ctx, sender, { preview: options.outboxMode === 'preview' });
  }

  function runCycle({ force = false } = {}): Promise<void> {
    if (stopping) return Promise.resolve();
    current ??= cycle(force)
      .catch((error: unknown) => log.error({ error }, '주기 실행 실패'))
      .finally(() => {
        current = null;
      });
    return current;
  }

  function status() {
    const sources = ctx.db.prepare(`SELECT * FROM sources ORDER BY id`).all() as Record<string, unknown>[];
    const outbox = ctx.db.prepare(`SELECT state, count(*) AS n FROM notification_outbox GROUP BY state`).all() as {
      state: string;
      n: number;
    }[];
    return {
      db: (ctx.db.prepare(`SELECT 1 AS ok`).get() as { ok: number }).ok === 1 ? 'ok' : 'error',
      dryRun: config.DRY_RUN,
      deals: (ctx.db.prepare(`SELECT count(*) AS n FROM deals`).get() as { n: number }).n,
      outbox: Object.fromEntries(outbox.map((row) => [row.state, row.n])),
      sources: sources.map((row) => ({
        id: row.id,
        enabled: row.enabled === 1,
        state: row.state,
        lastSuccessAt: row.last_success_at,
        nextRunAt: row.next_run_at,
        failCount: row.fail_count,
        lastError: row.last_error,
      })),
    };
  }

  const RECENT_LIMIT = 10;
  function recent() {
    const items = ctx.db
      .prepare(
        `SELECT o.id, p.title, o.payable_amount AS payable, d.purchase_url AS url, o.sent_at AS sentAt, o.state
         FROM notification_outbox o JOIN deals d ON d.id = o.deal_id JOIN posts p ON p.id = d.post_id
         WHERE o.state IN ('sent', 'dry_run') ORDER BY o.id DESC LIMIT ?`,
      )
      .all(RECENT_LIMIT);
    return { items };
  }

  return {
    ctx,
    runCycle,
    async start({ schedule = true } = {}) {
      server = createServer((req, res) => {
        const send = (code: number, body: unknown) =>
          res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));
        try {
          // 브라우저 DNS rebinding 으로 다른 사이트가 읽지 못하게 이 컴퓨터 이름으로 온 요청만 받는다.
          if (!LOOPBACK_HOST.test(req.headers.host ?? '')) return send(403, { error: 'forbidden host' });
          if (req.method === 'GET' && req.url === '/healthz') return send(200, { ok: true });
          if (req.method === 'GET' && req.url === '/status') return send(200, status());
          if (req.method === 'GET' && req.url === '/recent') return send(200, recent());
          send(404, { error: 'not found' });
        } catch (error) {
          log.error({ error }, '상태 API 오류');
          send(500, { error: 'internal error' });
        }
      });
      await new Promise<void>((resolve, reject) => {
        server!.once('error', reject);
        server!.listen(config.PORT, config.HOST, resolve);
      });
      if (schedule) {
        timer = setInterval(() => void runCycle(), TICK_MS);
        void runCycle();
      }
      const address = server.address() as AddressInfo;
      return { host: address.address, port: address.port };
    },
    async stop() {
      if (closed) return;
      stopping = true;
      if (timer) clearInterval(timer);
      await current;
      closed = true;
      releaseRunningJobs(ctx.db);
      if (server) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server!.close(() => resolve()));
      }
      ctx.db.close();
    },
  };
}
