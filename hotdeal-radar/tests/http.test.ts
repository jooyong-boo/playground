import { afterEach, describe, expect, it } from 'vitest';
import { createHttpClient, isBlockedAddress, type HttpClientOptions } from '../src/http.js';
import { collectSource } from '../src/pipeline.js';
import { rssAdapter } from '../src/sources.js';
import { NOW, count, fixture, makeCtx, startLocalServer } from './helpers.js';

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

async function serve(handler: Parameters<typeof startLocalServer>[0]) {
  const server = await startLocalServer(handler);
  closers.push(server.close);
  return server.url;
}

function client(options: Partial<HttpClientOptions> = {}) {
  const sleeps: number[] = [];
  const http = createHttpClient({
    timeoutMs: 2000,
    maxBytes: 1_000_000,
    maxPerHost: 1,
    allowPrivateNetwork: true,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    ...options,
  });
  return { http, sleeps };
}

const sourceRow = (ctx: ReturnType<typeof makeCtx>['ctx']) =>
  ctx.db.prepare(`SELECT * FROM sources WHERE id = 'rss-a'`).get() as Record<string, unknown>;

describe('HTTP 응답 처리', () => {
  it(`[task:hotdeal-radar-phase1:T-06] 429 는 Retry-After 만큼 다음 실행을 미룬다`, async () => {
    const url = await serve((_req, res) => {
      res.writeHead(429, { 'Retry-After': '120' }).end();
    });
    const { http } = client();
    expect(await http.get(url)).toEqual({ kind: 'rate_limited', retryAfterMs: 120_000 });
    const { ctx } = makeCtx({}, http);
    await collectSource(ctx, { id: 'rss-a', adapter: rssAdapter({ id: 'rss-a', url }) });
    const row = sourceRow(ctx);
    expect(row.state).toBe('rate_limited');
    expect(row.next_run_at).toBe(new Date(NOW.getTime() + 120_000).toISOString());
  });

  it(`[task:hotdeal-radar-phase1:T-06] 403 과 CAPTCHA 화면은 소스를 비활성화한다`, async () => {
    for (const handler of [
      (_req: unknown, res: import('node:http').ServerResponse) => res.writeHead(403).end(),
      (_req: unknown, res: import('node:http').ServerResponse) =>
        res.writeHead(200).end('<html><div class="g-recaptcha"></div>로봇이 아닙니다</html>'),
    ]) {
      const url = await serve(handler);
      const { http } = client();
      const { ctx } = makeCtx({}, http);
      await collectSource(ctx, { id: 'rss-a', adapter: rssAdapter({ id: 'rss-a', url }) });
      const row = sourceRow(ctx);
      expect(row.enabled).toBe(0);
      expect(row.state).toBe('blocked');
    }
  });

  it(`[task:hotdeal-radar-phase1:T-06] 304 는 정상으로 처리한다`, async () => {
    const url = await serve((req, res) => {
      if (req.headers['if-none-match'] === '"v1"') return void res.writeHead(304).end();
      res.writeHead(200, { ETag: '"v1"' }).end(fixture('feed-baseline.xml'));
    });
    const { http } = client();
    const { ctx, clock } = makeCtx({}, http);
    const def = { id: 'rss-a', adapter: rssAdapter({ id: 'rss-a', url }) };
    await collectSource(ctx, def);
    expect(sourceRow(ctx).etag).toBe('"v1"');
    clock.t = new Date(NOW.getTime() + 600_000);
    const summary = await collectSource(ctx, def);
    expect(summary.status).toBe('not_modified');
    const row = sourceRow(ctx);
    expect(row.state).toBe('ok');
    expect(row.fail_count).toBe(0);
    expect(row.last_success_at).toBe(clock.t.toISOString());
  });

  it(`[task:hotdeal-radar-phase1:T-06] 5xx 는 상한이 있는 지수 백오프로 재시도한다`, async () => {
    let calls = 0;
    const flaky = await serve((_req, res) => {
      calls += 1;
      if (calls <= 2) return void res.writeHead(503).end();
      res.writeHead(200).end('ok');
    });
    const first = client({ retryBaseMs: 500, retryMaxMs: 4000, maxRetries: 3 });
    expect((await first.http.get(flaky)).kind).toBe('ok');
    expect(first.sleeps).toEqual([500, 1000]);

    const down = await serve((_req, res) => res.writeHead(500).end());
    const second = client({ retryBaseMs: 500, retryMaxMs: 1500, maxRetries: 3 });
    expect((await second.http.get(down)).kind).toBe('error');
    expect(second.sleeps).toEqual([500, 1000, 1500]);
  });

  it(`[task:hotdeal-radar-phase1:T-06] 같은 호스트에는 동시에 1개 요청만 보낸다`, async () => {
    let active = 0;
    let peak = 0;
    const url = await serve((_req, res) => {
      active += 1;
      peak = Math.max(peak, active);
      setTimeout(() => {
        active -= 1;
        res.writeHead(200).end('ok');
      }, 40);
    });
    const { http } = client();
    await Promise.all([http.get(`${url}/a`), http.get(`${url}/b`), http.get(`${url}/c`)]);
    expect(peak).toBe(1);
  });
});

describe('SSRF 방어', () => {
  const strict = (options: Partial<HttpClientOptions> = {}) =>
    createHttpClient({ timeoutMs: 2000, maxBytes: 1000, maxPerHost: 1, maxRetries: 0, ...options });

  it(`[task:hotdeal-radar-phase1:T-07] http/https 외 스킴과 사설·loopback·link-local·메타데이터 주소를 거부한다`, async () => {
    let hits = 0;
    const local = await serve((_req, res) => {
      hits += 1;
      res.end('secret');
    });
    const http = strict();
    for (const url of [
      'ftp://example.com/a',
      'file:///etc/passwd',
      local,
      'http://localhost/',
      'http://10.0.0.1/',
      'http://192.168.0.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/',
      'http://[::ffff:127.0.0.1]/',
    ]) {
      expect((await http.get(url)).kind, url).toBe('refused');
    }
    expect(hits).toBe(0);
    expect(isBlockedAddress('93.184.216.34')).toBe(false);
    expect(isBlockedAddress('fd00:ec2::254')).toBe(true);
  });

  it(`[task:hotdeal-radar-phase1:T-07] 리다이렉트마다 주소를 다시 검사한다`, async () => {
    const requested: string[] = [];
    const http = strict({
      lookup: async (host) => (host === 'public.example' ? ['93.184.216.34'] : ['127.0.0.1']),
      fetchImpl: async (input) => {
        requested.push(String(input));
        return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } });
      },
    });
    expect((await http.get('https://public.example/go')).kind).toBe('refused');
    expect(requested).toEqual(['https://public.example/go']);
  });

  it(`[task:hotdeal-radar-phase1:T-07] 응답 크기 상한과 timeout 을 넘으면 중단한다`, async () => {
    const big = await serve((_req, res) => res.end('x'.repeat(5000)));
    expect(await strict({ allowPrivateNetwork: true }).get(big)).toMatchObject({ kind: 'error', error: 'too_large' });

    const slow = await serve(() => {
      /* 응답하지 않는다 */
    });
    const started = Date.now();
    expect(await strict({ allowPrivateNetwork: true, timeoutMs: 150 }).get(slow)).toMatchObject({
      kind: 'error',
      error: 'timeout',
    });
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('소스 상태 기록', () => {
  it(`[task:hotdeal-radar-phase1:T-06] 비활성화된 소스는 다시 요청하지 않는다`, async () => {
    let hits = 0;
    const url = await serve((_req, res) => {
      hits += 1;
      res.writeHead(403).end();
    });
    const { http } = client();
    const { ctx } = makeCtx({}, http);
    const def = { id: 'rss-a', adapter: rssAdapter({ id: 'rss-a', url }) };
    await collectSource(ctx, def);
    await collectSource(ctx, def);
    expect(hits).toBe(1);
    expect(count(ctx, `SELECT count(*) n FROM sources WHERE enabled = 0`)).toBe(1);
  });
});
