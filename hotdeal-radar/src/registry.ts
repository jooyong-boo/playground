import { readFileSync } from 'node:fs';
import type { Config } from './config.js';
import type { HttpClient, HttpOutcome } from './http.js';
import type { SourceDef } from './pipeline.js';
import { rssAdapter } from './sources.js';

/**
 * 실제 출처 목록. docs/sources.md 에서 자동 수집 허용·주기를 확인한 출처만 여기에 넣는다.
 * 1단계에는 허용 확인된 출처가 없어 비어 있다.
 */
export const LIVE_SOURCES: SourceDef[] = [];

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
