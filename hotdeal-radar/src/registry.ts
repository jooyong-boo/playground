import { readFileSync } from 'node:fs';
import type { Config } from './config.js';
import type { HttpClient, HttpOutcome } from './http.js';
import type { SourceDef } from './pipeline.js';
import { rssAdapter, ruliwebAdapter } from './sources.js';

export const RULIWEB_RSS = 'https://bbs.ruliweb.com/market/board/1020/rss';
export const PPOMPPU_RSS = 'https://www.ppomppu.co.kr/rss.php?id=ppomppu';

/** 실제 출처 목록. docs/sources.md 에서 사용을 정한 출처만 넣는다. */
export const LIVE_SOURCES: SourceDef[] = [
  { id: 'ruliweb', adapter: ruliwebAdapter({ id: 'ruliweb', url: RULIWEB_RSS }) },
  // 구매 링크를 얻을 수 없어(상세 페이지 403) 알림은 게이트에서 막힌다. 가격 관측과 같은 딜 묶기에만 쓰인다.
  { id: 'ppomppu', adapter: rssAdapter({ id: 'ppomppu', url: PPOMPPU_RSS, descriptionLinks: false }) },
];

const FIXTURE_DIR = new URL('../tests/fixtures/', import.meta.url);

/** SOURCE_FIXTURES=true 일 때만 쓰는 개발용 출처. 네트워크에 나가지 않고 fixture 파일을 읽는다. */
const fixtureHttp: HttpClient = {
  async get(url): Promise<HttpOutcome> {
    const name = url.replace(/^fixture:/, '');
    try {
      return { kind: 'ok', status: 200, body: readFileSync(new URL(name, FIXTURE_DIR), 'utf8'), finalUrl: url };
    } catch (error) {
      return { kind: 'error', error: (error as Error).message };
    }
  },
};

export function buildSources(config: Config): { sources: SourceDef[]; http?: HttpClient } {
  if (!config.SOURCE_FIXTURES) return { sources: LIVE_SOURCES };
  return {
    sources: [{ id: 'fixture-rss', adapter: rssAdapter({ id: 'fixture-rss', url: 'fixture:feed-new.xml' }) }],
    http: fixtureHttp,
  };
}
