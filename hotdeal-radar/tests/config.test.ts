import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { loadConfig, parseCliArgs, resolveDeliveryMode } from '../src/config.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

describe('설정', () => {
  it(`[task:hotdeal-radar-phase1:T-01] 스키마를 어기면 어긴 키 이름을 담아 실패하고, 기본값은 DRY_RUN=true·AI_PROVIDER=none 이다`, () => {
    expect(() => loadConfig({ PORT: 'abc', ALERT_MIN_SCORE: '150' })).toThrow(/PORT/);
    expect(() => loadConfig({ PORT: 'abc', ALERT_MIN_SCORE: '150' })).toThrow(/ALERT_MIN_SCORE/);
    const config = loadConfig({});
    expect(config.DRY_RUN).toBe(true);
    expect(config.AI_PROVIDER).toBe('none');
  });

  it(`[task:hotdeal-radar-phase1:T-01] 잘못된 설정으로 기동하면 키 이름을 출력하고 0 이 아닌 코드로 끝난다`, () => {
    const run = spawnSync(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
      cwd: ROOT,
      env: { ...process.env, PORT: 'abc', DATABASE_PATH: ':memory:' },
      encoding: 'utf8',
      timeout: 10000,
    });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/PORT/);
  });

  it(`[task:hotdeal-radar-phase1:T-02] DRY_RUN=false 인데 텔레그램 토큰·chat ID 가 없으면 live 전송을 거부하고 이유를 낸다`, () => {
    const noToken = loadConfig({ DRY_RUN: 'false' });
    expect(() => resolveDeliveryMode(noToken, !noToken.DRY_RUN)).toThrow(/TELEGRAM_BOT_TOKEN/);
    const withToken = loadConfig({ DRY_RUN: 'false', TELEGRAM_BOT_TOKEN: '1:abc', TELEGRAM_CHAT_ID: '5' });
    expect(resolveDeliveryMode(withToken, !withToken.DRY_RUN)).toBe('live');
  });

  it(`[task:hotdeal-radar-phase1:T-02] collect:once 는 --live 없이 실행하면 dry-run 이다`, () => {
    const config = loadConfig({ DRY_RUN: 'false', TELEGRAM_BOT_TOKEN: '1:abc', TELEGRAM_CHAT_ID: '5' });
    expect(resolveDeliveryMode(config, parseCliArgs(['collect-once']).live)).toBe('dry_run');
    expect(resolveDeliveryMode(config, parseCliArgs(['collect-once', '--live']).live)).toBe('live');
  });
});
