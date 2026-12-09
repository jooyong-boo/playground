import { z } from 'zod';

const int = (min: number, max: number, fallback: number) => z.coerce.number().int().min(min).max(max).default(fallback);

const schema = z.object({
  TZ: z.string().default('Asia/Seoul'),
  DATABASE_PATH: z.string().min(1).default('./data/hotdeal.sqlite'),
  BACKUP_DIR: z.string().min(1).default('./backups'),
  // 관리 API 는 이 컴퓨터 안에서만 연다. 외부 접속은 VPN/Tailscale 같은 별도 인증을 정한 뒤 넓힌다.
  HOST: z.enum(['127.0.0.1', '::1', 'localhost'], { message: 'loopback 주소(127.0.0.1, ::1, localhost)만 허용합니다' }).default('127.0.0.1'),
  PORT: int(0, 65535, 8787),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DEFAULT_POLL_INTERVAL_SECONDS: int(60, 86_400, 300),
  MAX_SOURCE_CONCURRENCY: int(1, 32, 4),
  MAX_PER_HOST_CONCURRENCY: int(1, 4, 1),
  HTTP_TIMEOUT_MS: int(100, 120_000, 10_000),
  HTTP_MAX_BYTES: int(1_000, 50_000_000, 2_000_000),
  DRY_RUN: z.stringbool().default(true),
  ALERT_MIN_SCORE: int(0, 100, 76),
  // 서버가 꺼져 있던 사이 쌓인 알림은 이만큼 지나면 이미 품절일 가능성이 커 보내지 않는다.
  OUTBOX_MAX_AGE_MINUTES: int(1, 10_080, 180),
  CANDIDATE_MIN_SCORE: int(0, 100, 70),
  DISCOVERY_MIN_SCORE: int(0, 100, 85),
  REALERT_DROP_PCT: z.coerce.number().min(0).max(100).default(8),
  REALERT_DROP_KRW: int(0, 100_000_000, 30_000),
  REALERT_MIN_PCT: z.coerce.number().min(0).max(100).default(3),
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_CHAT_ID: z.string().optional(),
  // AI 어댑터는 4단계에서 붙인다. 그 전에는 규칙 기반만 돈다.
  AI_PROVIDER: z.literal('none', { message: '1단계는 none 만 지원합니다(AI 어댑터는 4단계)' }).default('none'),
  SOURCE_FIXTURES: z.stringbool().default(false),
});

export type Config = z.infer<typeof schema>;

export class ConfigError extends Error {}

/** 환경변수를 검증한다. 빈 문자열은 설정하지 않은 것으로 본다. */
export function loadConfig(env: Record<string, string | undefined>): Config {
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined && value !== ''));
  const parsed = schema.safeParse(present);
  if (parsed.success) return parsed.data;
  const lines = parsed.error.issues.map((issue) => `- ${issue.path.join('.')}: ${issue.message}`);
  throw new ConfigError(`설정 오류:\n${lines.join('\n')}`);
}

export type DeliveryMode = 'live' | 'dry_run';

export function resolveDeliveryMode(config: Config, requestLive: boolean): DeliveryMode {
  if (!requestLive) return 'dry_run';
  const missing = (['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID'] as const).filter((key) => !config[key]);
  if (missing.length > 0) {
    throw new ConfigError(`live 전송을 거부합니다: ${missing.join(', ')} 가 비어 있습니다. .env 에 넣거나 DRY_RUN=true 로 두세요.`);
  }
  return 'live';
}

/** CLI 는 --live 를 명시해야만 실제로 보낸다. */
export function parseCliArgs(argv: string[]): { command: string; live: boolean } {
  return { command: argv.find((arg) => !arg.startsWith('--')) ?? '', live: argv.includes('--live') };
}
