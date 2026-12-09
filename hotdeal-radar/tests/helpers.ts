import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createLogger } from '../src/log.js';
import type { HttpClient, HttpOutcome } from '../src/http.js';
import { normalizeTitle } from '../src/normalize.js';
import { upsertProduct, type Ctx } from '../src/pipeline.js';
import type { HtmlSelectors } from '../src/sources.js';

export const NOW = new Date('2026-12-09T04:30:00Z');

export const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

export function fakeHttp(pages: Record<string, string>): HttpClient {
  return {
    get: async (url: string): Promise<HttpOutcome> => {
      const body = pages[url];
      return body === undefined
        ? { kind: 'error', error: `fixture 없음: ${url}` }
        : { kind: 'ok', status: 200, body, finalUrl: url };
    },
  };
}

export function makeCtx(env: Record<string, string> = {}, http: HttpClient = fakeHttp({})) {
  const config = loadConfig({ DATABASE_PATH: ':memory:', ...env });
  const db = openDb(':memory:');
  const clock = { t: NOW };
  const ctx: Ctx = {
    db,
    config,
    log: createLogger({ level: 'silent' }),
    now: () => clock.t,
    http,
  };
  return { ctx, clock };
}

const DAY = 86_400_000;

export function seedHistory(ctx: Ctx, entries: { title: string; prices: number[] }[]) {
  for (const { title, prices } of entries) {
    const productId = upsertProduct(ctx.db, normalizeTitle(title));
    prices.forEach((price, i) => {
      const observedAt = new Date(ctx.now().getTime() - (i + 3) * DAY).toISOString();
      ctx.db
        .prepare(
          `INSERT INTO price_observations (product_id, payable_amount, shipping, observed_at, conditions)
           VALUES (?, ?, 0, ?, 'seed')`,
        )
        .run(productId, price, observedAt);
    });
  }
}

export const seedFixtureHistory = (ctx: Ctx) =>
  seedHistory(ctx, JSON.parse(fixture('history.json')) as { title: string; prices: number[] }[]);

export async function startLocalServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export const count = (ctx: Ctx, sql: string, ...params: (string | number)[]) =>
  Number((ctx.db.prepare(sql).get(...params) as { n: number }).n);

export const SELECTORS: HtmlSelectors = {
  item: 'li.deal',
  title: 'a.title',
  link: 'a.title',
  purchase: 'a.buy',
  time: 'time',
  price: 'span.price',
};

