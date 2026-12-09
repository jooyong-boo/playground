import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../src/log.js';

describe('로그 마스킹', () => {
  it(`[task:hotdeal-radar-phase1:T-24] 토큰·API 키·URL 의 토큰 파라미터가 마스킹되어 나온다`, () => {
    let out = '';
    const destination = new Writable({
      write(chunk, _enc, done) {
        out += chunk;
        done();
      },
    });
    const log = createLogger({ level: 'info', destination, secrets: ['123456:AAH-secret_token'] });
    log.info(
      {
        url: 'https://api.telegram.org/bot123456:AAH-secret_token/sendMessage',
        source: 'https://feed.example/rss?page=1&token=zzz999&api_key=kkk111',
        apiKey: 'sk-live-abcdef',
        nested: { authorization: 'Bearer qqq' },
      },
      '요청 실패 123456:AAH-secret_token',
    );
    expect(out).not.toMatch(/AAH-secret_token|zzz999|kkk111|sk-live-abcdef|qqq/);
    expect(out).toContain('page=1');
    expect(out).toContain('요청 실패');
  });
});
