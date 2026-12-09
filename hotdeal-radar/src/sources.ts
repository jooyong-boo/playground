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
  /** 목록에 구매 링크가 없는 출처: 새 글의 상세 페이지에서 구매 링크를 찾는다(baseline 에는 부르지 않는다). */
  purchaseLink?(post: RawPost, http: HttpClient): Promise<PurchaseLookup>;
}

/** 상세 페이지 결과. 429·차단은 출처 전체 신호라 위로 올리고, 그 밖의 실패는 그 글의 링크만 비운다. */
export type PurchaseLookup = { url: string | null } | Extract<FetchResult, { status: 'rate_limited' | 'blocked' }>;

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

const BLOCK_PAGE = /g-recaptcha|h-captcha|cf-chl|captcha|로봇이 아닙니다|로그인이 필요|login required/i;

/** 글이 하나도 없는 HTML 응답이 CAPTCHA·로그인 화면이면 접근 제한으로 본다. 글 본문의 같은 문구로는 막지 않는다. */
function blockedPage(outcome: Extract<HttpOutcome, { kind: 'ok' }>, posts: RawPost[]): FetchResult | null {
  if (posts.length > 0) return null;
  const isHtml = /html/i.test(outcome.contentType ?? '') || /^\s*(<!doctype html|<html)/i.test(outcome.body);
  return isHtml && BLOCK_PAGE.test(outcome.body) ? { status: 'blocked', posts: [], error: 'CAPTCHA 또는 로그인 화면' } : null;
}

const xml = new XMLParser({ ignoreAttributes: true, parseTagValue: false, trimValues: true });
const URL_IN_TEXT = /https?:\/\/[^\s"'<>]+/g;

/** descriptionLinks=false: 설명에 썸네일·잘린 주소만 있는 출처는 설명 속 주소를 구매 링크로 쓰지 않는다. */
export function parseRss(body: string, source: string, now: Date, descriptionLinks = true): RawPost[] {
  const doc = xml.parse(body) as { rss?: { channel?: { item?: unknown } } };
  const items = doc.rss?.channel?.item;
  const list = (Array.isArray(items) ? items : items ? [items] : []) as Record<string, unknown>[];
  return list.map((item) => {
    const url = text(item.link);
    const title = text(item.title);
    const purchaseUrl = descriptionLinks
      ? ((text(item.description).match(URL_IN_TEXT) ?? []).find((candidate) => candidate !== url) ?? null)
      : null;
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

export function rssAdapter(options: { id: string; url: string; descriptionLinks?: boolean }): SourceAdapter {
  return {
    id: options.id,
    async fetchLatest(ctx) {
      const outcome = await ctx.http.get(options.url, { etag: ctx.etag, lastModified: ctx.lastModified });
      if (outcome.kind !== 'ok') return nonOk(outcome);
      let posts: RawPost[];
      try {
        posts = parseRss(outcome.body, options.id, ctx.now, options.descriptionLinks);
      } catch {
        posts = [];
      }
      return blockedPage(outcome, posts) ?? {
        status: 'ok',
        posts,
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
      const posts = parseHtml(outcome.body, options.id, options.selectors, outcome.finalUrl, ctx.now);
      return blockedPage(outcome, posts) ?? {
        status: 'ok',
        posts,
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

/** 루리웹 상세 페이지의 '출처' 블록에서 구매 링크를 꺼낸다. */
export function ruliwebPurchaseLink(html: string): string | null {
  const href = load(html)('.source_url a').first().attr('href');
  if (!href) return null;
  try {
    const link = new URL(href);
    // 루리웹 외부 링크 중계(link.php?ol=)는 원래 주소만 꺼낸다. 이 주소로 요청을 보내지는 않는다.
    const target = link.hostname.endsWith('ruliweb.com') && link.pathname === '/link.php' ? new URL(link.searchParams.get('ol') ?? '') : link;
    return /^https?:$/.test(target.protocol) ? target.toString() : null;
  } catch {
    return null;
  }
}

/** 루리웹 RSS: 설명에는 썸네일만 있어 구매 링크는 상세 페이지에서 읽는다. 상세 실패는 그 글의 구매 링크만 비운다. */
export function ruliwebAdapter(options: { id: string; url: string }): SourceAdapter {
  return {
    ...rssAdapter({ ...options, descriptionLinks: false }),
    async purchaseLink(post, http) {
      const outcome = await http.get(post.url);
      if (outcome.kind === 'rate_limited' || outcome.kind === 'blocked') return nonOk(outcome) as PurchaseLookup;
      return { url: outcome.kind === 'ok' ? ruliwebPurchaseLink(outcome.body) : null };
    },
  };
}
