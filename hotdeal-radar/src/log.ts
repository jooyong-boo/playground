import pino, { type DestinationStream, type Logger } from 'pino';

export type { Logger };

const SECRET_KEY = /token|secret|password|passwd|api[_-]?key|apikey|authorization|cookie/i;
const SECRET_QUERY = /([?&](?:token|access_token|api_key|apikey|key|secret|sig|signature|auth)=)[^&#\s"]+/gi;
const TELEGRAM_BOT_PATH = /\/bot\d+:[\w-]+/g;
const MASK = '***';

export function maskText(text: string, secrets: readonly string[] = []): string {
  let masked = text.replace(TELEGRAM_BOT_PATH, `/bot${MASK}`).replace(SECRET_QUERY, `$1${MASK}`);
  for (const secret of secrets) masked = masked.split(secret).join(MASK);
  return masked;
}

function maskValue(value: unknown, secrets: readonly string[], depth = 0): unknown {
  if (typeof value === 'string') return maskText(value, secrets);
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => maskValue(item, secrets, depth + 1));
  if (value instanceof Error) return { type: value.name, message: maskText(value.message, secrets) };
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [key, SECRET_KEY.test(key) ? MASK : maskValue(inner, secrets, depth + 1)]),
  );
}

export function createLogger(options: {
  level: string;
  destination?: DestinationStream;
  secrets?: (string | undefined)[];
}): Logger {
  const secrets = (options.secrets ?? []).filter((s): s is string => typeof s === 'string' && s.length >= 4);
  return pino(
    {
      level: options.level,
      formatters: { log: (object) => maskValue(object, secrets) as Record<string, unknown> },
      hooks: {
        logMethod(args, method) {
          method.apply(this, args.map((arg) => (typeof arg === 'string' ? maskText(arg, secrets) : arg)) as typeof args);
        },
      },
    },
    options.destination,
  );
}
