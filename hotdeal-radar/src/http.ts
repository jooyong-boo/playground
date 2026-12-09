import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

export type HttpOutcome =
  | { kind: 'ok'; status: number; body: string; finalUrl: string; etag?: string; lastModified?: string }
  | { kind: 'not_modified' }
  | { kind: 'rate_limited'; retryAfterMs: number }
  | { kind: 'blocked'; reason: string }
  | { kind: 'refused'; reason: string }
  | { kind: 'error'; error: string };

export interface HttpClient {
  get(url: string, conditional?: { etag?: string | null; lastModified?: string | null }): Promise<HttpOutcome>;
}

export interface HttpClientOptions {
  timeoutMs: number;
  maxBytes: number;
  maxPerHost: number;
  maxRetries?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  /** 테스트·내부 신뢰 주소(로컬 Ollama 등) 전용. 수집 경로에서는 켜지 않는다. */
  allowPrivateNetwork?: boolean;
  lookup?: (host: string) => Promise<string[]>;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const MAX_REDIRECTS = 5;
const DEFAULT_RETRY_AFTER_MS = 60_000;
const USER_AGENT = 'hotdeal-radar/0.1 (personal, low-rate)';
const BLOCK_PAGE = /g-recaptcha|h-captcha|cf-chl|captcha|로봇이 아닙니다|로그인이 필요|login required/i;

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

export function isBlockedAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return isBlockedAddress(mapped);
  const family = isIP(address);
  if (family === 0) return true;
  return blocked.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

class Refused extends Error {}

async function defaultLookup(host: string): Promise<string[]> {
  return (await dnsLookup(host, { all: true })).map((entry) => entry.address);
}

function parseRetryAfter(value: string | null, now = Date.now()): number {
  if (!value) return DEFAULT_RETRY_AFTER_MS;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? DEFAULT_RETRY_AFTER_MS : Math.max(0, date - now);
}

async function readLimited(response: Response, maxBytes: number): Promise<string | null> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel();
    return null;
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** 호스트별 동시 요청 수를 제한한다. */
function hostLimiter(limit: number) {
  const hosts = new Map<string, { active: number; waiting: (() => void)[] }>();
  return async <T>(host: string, task: () => Promise<T>): Promise<T> => {
    const slot = hosts.get(host) ?? { active: 0, waiting: [] };
    hosts.set(host, slot);
    if (slot.active >= limit) await new Promise<void>((resolve) => slot.waiting.push(resolve));
    slot.active += 1;
    try {
      return await task();
    } finally {
      slot.active -= 1;
      slot.waiting.shift()?.();
      if (slot.active === 0 && slot.waiting.length === 0) hosts.delete(host);
    }
  };
}

type Attempt = HttpOutcome | { kind: 'retry'; error: string };

export function createHttpClient(options: HttpClientOptions): HttpClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const lookup = options.lookup ?? defaultLookup;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const maxRetries = options.maxRetries ?? 3;
  const retryBaseMs = options.retryBaseMs ?? 1000;
  const retryMaxMs = options.retryMaxMs ?? 30_000;
  const limit = hostLimiter(options.maxPerHost);

  async function assertAllowed(url: URL): Promise<void> {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Refused(`허용하지 않는 스킴 ${url.protocol}`);
    if (options.allowPrivateNetwork) return;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    // ponytail: 검사와 실제 연결 사이에 DNS 가 바뀌는(rebinding) 경우는 막지 못한다. 필요하면 검사한 주소로 직접 연결하는 dispatcher 로 바꾼다.
    const addresses = isIP(host) ? [host] : await lookup(host).catch(() => [] as string[]);
    if (addresses.length === 0) throw new Refused(`주소를 풀 수 없음 ${host}`);
    const bad = addresses.find(isBlockedAddress);
    if (bad) throw new Refused(`내부 주소로 향함 ${host} → ${bad}`);
  }

  async function attempt(start: URL, headers: Record<string, string>): Promise<Attempt> {
    let url = start;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      await assertAllowed(url);
      const response = await fetchImpl(url, {
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(options.timeoutMs),
      });
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && response.status !== 304 && location) {
        await response.body?.cancel();
        url = new URL(location, url);
        continue;
      }
      if (response.status === 304) return { kind: 'not_modified' };
      if (response.status === 429) {
        await response.body?.cancel();
        return { kind: 'rate_limited', retryAfterMs: parseRetryAfter(response.headers.get('retry-after')) };
      }
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel();
        return { kind: 'blocked', reason: `HTTP ${response.status}` };
      }
      if (response.status >= 500) {
        await response.body?.cancel();
        return { kind: 'retry', error: `HTTP ${response.status}` };
      }
      if (response.status >= 400) {
        await response.body?.cancel();
        return { kind: 'error', error: `HTTP ${response.status}` };
      }
      const body = await readLimited(response, options.maxBytes);
      if (body === null) return { kind: 'error', error: 'too_large' };
      if (BLOCK_PAGE.test(body)) return { kind: 'blocked', reason: 'CAPTCHA 또는 로그인 화면' };
      return {
        kind: 'ok',
        status: response.status,
        body,
        finalUrl: url.toString(),
        etag: response.headers.get('etag') ?? undefined,
        lastModified: response.headers.get('last-modified') ?? undefined,
      };
    }
    return { kind: 'error', error: 'too_many_redirects' };
  }

  async function guarded(url: URL, headers: Record<string, string>): Promise<Attempt> {
    try {
      return await attempt(url, headers);
    } catch (error) {
      if (error instanceof Refused) return { kind: 'refused', reason: error.message };
      const name = (error as Error).name;
      if (name === 'TimeoutError' || name === 'AbortError') return { kind: 'retry', error: 'timeout' };
      return { kind: 'retry', error: (error as Error).message };
    }
  }

  return {
    async get(raw, conditional = {}) {
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        return { kind: 'refused', reason: '잘못된 URL' };
      }
      const headers: Record<string, string> = { 'user-agent': USER_AGENT };
      if (conditional.etag) headers['if-none-match'] = conditional.etag;
      if (conditional.lastModified) headers['if-modified-since'] = conditional.lastModified;

      for (let tries = 0; ; tries += 1) {
        const result = await limit(url.host, () => guarded(url, headers));
        if (result.kind !== 'retry') return result;
        if (tries >= maxRetries) return { kind: 'error', error: result.error };
        await sleep(Math.min(retryBaseMs * 2 ** tries, retryMaxMs));
      }
    },
  };
}
