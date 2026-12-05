// 세 제공자 CLI 를 부르는 규칙. 근거는 2026-12-06 로컬 도움말과 실측 출력(tests/fixtures/real).
//   codex exec: -s read-only, --output-schema, --json, -o, CODEX_API_KEY 는 exec 전용(공식 문서)
//   claude -p: --tools "" 로 도구 없음, --json-schema, ANTHROPIC_API_KEY 는 -p 에서 로그인보다 우선(공식 문서)
//   Gemini 계정: Gemini CLI 의 개인 Google 로그인이 2026-06-18 에 중단돼 후속인 Antigravity CLI(agy) 를 쓴다
//   Gemini API 키: Gemini CLI(-p, -o json, --approval-mode plan), GEMINI_API_KEY
import type { Failure, FailureKind, ProviderChoice, ProviderId } from './types.js';

export type CliName = 'codex' | 'claude' | 'agy' | 'gemini';
export interface ResolvedCli {
  command: string;
  prefixArgs: string[];
  env?: Record<string, string>;
}
export interface Invocation {
  command: string;
  args: string[];
  env: Record<string, string>;
}
export interface InvocationInput {
  choice: ProviderChoice;
  prompt: string;
  schemaFile: string;
  schema: object;
  outputFile: string;
  cwd: string;
  cli: ResolvedCli;
  apiKey?: string;
  baseEnv: NodeJS.ProcessEnv;
}
export type ParseResult = { ok: true; data: unknown } | { ok: false; failure: Failure };

export const PROVIDER_LABELS: Record<ProviderId, { name: string; account: string; apiKey: string }> = {
  codex: { name: 'Codex', account: 'ChatGPT 계정 로그인', apiKey: 'OpenAI API 키' },
  claude: { name: 'Claude Code', account: 'Claude 계정 로그인', apiKey: 'Anthropic API 키' },
  gemini: { name: 'Gemini', account: 'Google 계정 로그인 (Antigravity CLI)', apiKey: 'Gemini API 키 (Gemini CLI)' },
};

export function cliFor(choice: ProviderChoice): CliName {
  if (choice.provider === 'gemini') return choice.auth === 'account' ? 'agy' : 'gemini';
  return choice.provider;
}

const API_KEY_ENV: Record<ProviderId, string> = {
  codex: 'CODEX_API_KEY',
  claude: 'ANTHROPIC_API_KEY',
  gemini: 'GEMINI_API_KEY',
};
export function apiKeyEnvName(p: ProviderId): string {
  return API_KEY_ENV[p];
}

/**
 * 자식에게 넘길 환경변수 허용 목록. 상속을 막아야 계정 모드에서 다른 곳의 API 키가 끼어들어
 * 화면에 보인 연결 방식과 실제 방식이 달라지는 일이 없다(키가 있으면 키가 우선한다: Claude·Gemini 문서).
 */
const PASS_ENV = [
  'PATH', 'Path', 'PATHEXT', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'ProgramData',
  'SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'USER', 'USERNAME', 'LOGNAME',
  'SHELL', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS',
  'CODEX_HOME', 'GEMINI_CLI_HOME', 'CLAUDE_CONFIG_DIR',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE',
];

export function childEnv(baseEnv: NodeJS.ProcessEnv, extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of PASS_ENV) {
    const v = baseEnv[k];
    if (v !== undefined) env[k] = v;
  }
  return { ...env, ...extra };
}

const PRINT_TIMEOUT = '900s';
// codex 의 -s read-only 는 쓰기만 막고 모델이 만든 읽기 셸 명령은 승인 없이 돌린다. 그래서 도구 자체를 끈다.
// `-c features.x=false` 는 모르는 이름을 무시하므로 codex 판이 달라도 실행이 깨지지 않는다(`--disable` 은 오류).
const CODEX_NO_TOOLS = ['shell_tool', 'unified_exec', 'view_image', 'apps', 'browser_use', 'in_app_browser', 'image_generation']
  .flatMap((f) => ['-c', `features.${f}=false`]);

function argsFor(cli: CliName, i: InvocationInput): string[] {
  switch (cli) {
    case 'codex':
      return ['exec', '--json', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '-s', 'read-only',
        ...CODEX_NO_TOOLS, '--output-schema', i.schemaFile, '-o', i.outputFile, '-C', i.cwd, i.prompt];
    case 'claude':
      return ['-p', i.prompt, '--output-format', 'json', '--json-schema', JSON.stringify(i.schema), '--tools', '',
        '--no-session-persistence', '--strict-mcp-config'];
    case 'agy':
      return ['-p', i.prompt, '--output-format', 'json', '--json-schema', i.schemaFile, '--mode', 'plan',
        '--print-timeout', PRINT_TIMEOUT];
    case 'gemini':
      return ['-p', i.prompt, '-o', 'json', '--approval-mode', 'plan', '--skip-trust'];
  }
}

export function buildInvocation(i: InvocationInput): Invocation {
  const cli = cliFor(i.choice);
  const keyEnv: Record<string, string> = {};
  if (i.choice.auth === 'apiKey') {
    if (!i.apiKey) throw new Error(`${PROVIDER_LABELS[i.choice.provider].apiKey}가 저장돼 있지 않습니다`);
    keyEnv[apiKeyEnvName(i.choice.provider)] = i.apiKey;
  }
  return {
    command: i.cli.command,
    args: [...i.cli.prefixArgs, ...argsFor(cli, i)],
    env: childEnv(i.baseEnv, { ...i.cli.env, ...keyEnv }),
  };
}

const AUTH = /invalid api key|invalid x-api-key|please run \/login|not logged in|unauthori[sz]ed|\b401\b|\b403\b|login required|manual authorization is required|no longer supported for gemini code assist|api key not valid|authentication (failed|required)/i;
const LIMIT = /usage limit|hit your (usage )?limit|rate.?limit|too many requests|\b429\b|resource_exhausted|quota|credit balance|exhausted your capacity|overloaded|\b529\b/i;
const DISCONNECTED = /stream disconnected|econnreset|enotfound|etimedout|econnrefused|eai_again|connection error|network error|socket hang up|fetch failed|getaddrinfo|no such host|dial tcp|failed to connect|timed out/i;

export function classifyFailure(text: string): FailureKind {
  if (AUTH.test(text)) return 'auth';
  if (LIMIT.test(text)) return 'limit';
  if (DISCONNECTED.test(text)) return 'disconnected';
  return 'other';
}

const MAX_MESSAGE = 600;
function failure(text: string, kind?: FailureKind): ParseResult {
  const message = text.trim().split('\n').filter(Boolean).slice(-6).join('\n').slice(-MAX_MESSAGE) || '응답이 비어 있습니다';
  return { ok: false, failure: { kind: kind ?? classifyFailure(text), message } };
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** 모델이 쓴 글에서 JSON 객체를 꺼낸다: 통째로 JSON → ```json 블록 → 첫 { 부터 마지막 } 까지. */
export function extractJson(text: string): unknown {
  const t = text.trim();
  const whole = tryJson(t);
  if (whole !== undefined) return whole;
  const block = /```(?:json)?\s*\n([\s\S]*?)\n```/.exec(t)?.[1];
  if (block && tryJson(block) !== undefined) return tryJson(block);
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  return a >= 0 && b > a ? tryJson(t.slice(a, b + 1)) : undefined;
}

function dataOrInvalid(data: unknown, raw: string): ParseResult {
  if (data && typeof data === 'object' && !Array.isArray(data)) return { ok: true, data };
  return failure(`정해진 형식으로 답하지 않았습니다: ${raw.slice(0, 200)}`, 'invalid_output');
}

function parseCodex(code: number | null, stdout: string, stderr: string, last?: string): ParseResult {
  let text = last?.trim() ?? '';
  const errors: string[] = [];
  for (const line of stdout.split('\n')) {
    const ev = tryJson(line) as { type?: string; message?: string; error?: { message?: string }; item?: { type?: string; text?: string } } | undefined;
    if (!ev) continue;
    if (ev.type === 'error' && ev.message) errors.push(ev.message);
    if (ev.type === 'turn.failed' && ev.error?.message) errors.push(ev.error.message);
    if (!last?.trim() && ev.type === 'item.completed' && ev.item?.type === 'agent_message') text = ev.item.text ?? '';
  }
  if (errors.length || (code !== 0 && !text)) return failure(`${errors.join('\n')}\n${stderr}`);
  return dataOrInvalid(extractJson(text), text);
}

function parseClaude(code: number | null, stdout: string, stderr: string): ParseResult {
  const res = extractJson(stdout) as { is_error?: boolean; result?: string; api_error_status?: number | null; structured_output?: unknown } | undefined;
  if (!res) return failure(`${stdout}\n${stderr}`);
  if (res.is_error || code !== 0) return failure(`${res.api_error_status ?? ''} ${res.result ?? ''}\n${stderr}`);
  return dataOrInvalid(res.structured_output ?? extractJson(res.result ?? ''), res.result ?? '');
}

function parseAgy(code: number | null, stdout: string, stderr: string): ParseResult {
  const res = extractJson(stdout) as { status?: string; response?: string; structured_output?: unknown } | undefined;
  if (!res || code !== 0 || (res.status && res.status !== 'SUCCESS')) return failure(`${res?.status ?? ''} ${res?.response ?? ''}\n${stderr}\n${res ? '' : stdout}`);
  return dataOrInvalid(res.structured_output ?? extractJson(res.response ?? ''), res.response ?? '');
}

function parseGemini(code: number | null, stdout: string, stderr: string): ParseResult {
  const res = extractJson(stdout) as { response?: string; error?: { message?: string } } | undefined;
  if (!res || res.error || code !== 0) return failure(`${res?.error?.message ?? ''}\n${stderr}\n${res ? '' : stdout}`);
  return dataOrInvalid(extractJson(res.response ?? ''), res.response ?? '');
}

export function parseOutput(cli: CliName, code: number | null, stdout: string, stderr: string, lastMessage?: string): ParseResult {
  switch (cli) {
    case 'codex':
      return parseCodex(code, stdout, stderr, lastMessage);
    case 'claude':
      return parseClaude(code, stdout, stderr);
    case 'agy':
      return parseAgy(code, stdout, stderr);
    case 'gemini':
      return parseGemini(code, stdout, stderr);
  }
}
