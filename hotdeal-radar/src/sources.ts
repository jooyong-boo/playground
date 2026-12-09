import { load } from 'cheerio';
import { XMLParser } from 'fast-xml-parser';
import type { HttpClient, HttpOutcome } from './http.js';

export interface RawPost {
  source: string;
  externalId: string;
  title: string;
  url: string;
  purchaseUrl: string | null;
  /** 원문 게시 시각. 원문에 없으면 null (발견 시각으로 채우지 않는다) */
  publishedAt: string | null;
  discoveredAt: string;
  rawPriceText: string;
}

export interface FetchContext {
  http: HttpClient;
  etag?: string | null;
  lastModified?: string | null;
  now: Date;
}

export type FetchResult =
  | { status: 'ok'; posts: RawPost[]; etag?: string; lastModified?: string }
  | { status: 'not_modified'; posts: [] }
  | { status: 'rate_limited'; posts: []; retryAfterMs: number }
  | { status: 'blocked' | 'refused' | 'error'; posts: []; error: string };

export interface SourceAdapter {
  id: string;
  fetchLatest(ctx: FetchContext): Promise<FetchResult>;
}

function toIso(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

const text = (value: unknown): string =>
  typeof value === 'string' || typeof value === 'number'
    ? String(value).trim()
    : value && typeof value === 'object' && '#text' in value
      ? String((value as { '#text': unknown })['#text']).trim()
      : '';

function nonOk(outcome: Exclude<HttpOutcome, { kind: 'ok' }>): FetchResult {
  switch (outcome.kind) {
    case 'not_modified':
      return { status: 'not_modified', posts: [] };
    case 'rate_limited':
      return { status: 'rate_limited', posts: [], retryAfterMs: outcome.retryAfterMs };
    case 'blocked':
    case 'refused':
      return { status: outcome.kind, posts: [], error: outcome.reason };
    case 'error':
      return { status: 'error', posts: [], error: outcome.error };
  }
}

const xml = new XMLParser({ ignoreAttributes: true, parseTagValue: false, trimValues: true });
const URL_IN_TEXT = /https?:\/\/[^\s"'<>]+/g;

export function parseRss(body: string, source: string, now: Date): RawPost[] {
  const doc = xml.parse(body) as { rss?: { channel?: { item?: unknown } } };
  const items = doc.rss?.channel?.item;
  const list = (Array.isArray(items) ? items : items ? [items] : []) as Record<string, unknown>[];
  return list.map((item) => {
    const url = text(item.link);
    const title = text(item.title);
    const purchaseUrl = (text(item.description).match(URL_IN_TEXT) ?? []).find((candidate) => candidate !== url) ?? null;
    return {
      source,
      externalId: text(item.guid) || url,
      title,
      url,
      purchaseUrl,
      publishedAt: toIso(text(item.pubDate)),
      discoveredAt: now.toISOString(),
      rawPriceText: title,
    };
  });
}

export function rssAdapter(options: { id: string; url: string }): SourceAdapter {
  return {
    id: options.id,
    async fetchLatest(ctx) {
      const outcome = await ctx.http.get(options.url, { etag: ctx.etag, lastModified: ctx.lastModified });
      if (outcome.kind !== 'ok') return nonOk(outcome);
      return {
        status: 'ok',
        posts: parseRss(outcome.body, options.id, ctx.now),
        etag: outcome.etag,
        lastModified: outcome.lastModified,
      };
    },
  };
}

export interface HtmlSelectors {
  item: string;
  title: string;
  link: string;
  purchase?: string;
  time?: string;
  price?: string;
}

function absolute(href: string | undefined, base: string): string {
  if (!href) return '';
  try {
    return new URL(href, base).toString();
  } catch {
    return '';
  }
}

/** 허용 확인된 공개 목록 HTML 을 읽는다. selector 는 출처 조사(docs/sources.md) 후에만 정한다. */
export function parseHtml(body: string, source: string, selectors: HtmlSelectors, baseUrl: string, now: Date): RawPost[] {
  const $ = load(body);
  return $(selectors.item)
    .toArray()
    .map((element) => {
      const item = $(element);
      const title = item.find(selectors.title).first().text().trim();
      const url = absolute(item.find(selectors.link).first().attr('href'), baseUrl);
      const purchase = selectors.purchase ? absolute(item.find(selectors.purchase).first().attr('href'), baseUrl) : '';
      const time = selectors.time ? item.find(selectors.time).first().attr('datetime') : undefined;
      const price = selectors.price ? item.find(selectors.price).first().text().trim() : '';
      return {
        source,
        externalId: url,
        title,
        url,
        purchaseUrl: purchase || null,
        publishedAt: toIso(time),
        discoveredAt: now.toISOString(),
        rawPriceText: /원/.test(title) ? title : `${title} ${price}`.trim(),
      };
    });
}

export function htmlAdapter(options: { id: string; url: string; selectors: HtmlSelectors }): SourceAdapter {
  return {
    id: options.id,
    async fetchLatest(ctx) {
      const outcome = await ctx.http.get(options.url, { etag: ctx.etag, lastModified: ctx.lastModified });
      if (outcome.kind !== 'ok') return nonOk(outcome);
      return {
        status: 'ok',
        posts: parseHtml(outcome.body, options.id, options.selectors, outcome.finalUrl, ctx.now),
        etag: outcome.etag,
        lastModified: outcome.lastModified,
      };
    },
  };
}

const MIN_REQUIRED_FIELD_RATIO = 0.9;

/** 빈 목록이나 필수 필드(제목·링크) 존재율 저하는 정상 무소식이 아니라 파서 이상으로 본다. */
export function detectDrift(posts: RawPost[]): string | null {
  if (posts.length === 0) return '목록이 비어 있음';
  const complete = posts.filter((post) => post.title !== '' && post.url !== '').length;
  const ratio = complete / posts.length;
  return ratio < MIN_REQUIRED_FIELD_RATIO ? `필수 필드 존재율 ${(ratio * 100).toFixed(0)}%` : null;
}
