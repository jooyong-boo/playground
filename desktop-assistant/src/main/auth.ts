// 계정 로그인과 상태 확인. 각 CLI 의 공식 명령만 쓴다(2026-12-06 로컬 도움말·실측).
//   codex login / codex login status       → "Logged in using ChatGPT" 면 계정 로그인
//   claude auth login --claudeai / claude auth status --json → loggedIn, authMethod
//   agy acp: initialize → authenticate{methodId:'oauth-personal'} 로 Google 로그인,
//            session/new 가 sessionId 를 주면 로그인됨, -32000 "Authentication required" 면 아님 (모델 호출 없음)
import { spawn } from 'node:child_process';
import os from 'node:os';
import { runProcess } from '../core/agentProcess.js';
import { childEnv, type ResolvedCli } from '../core/providers.js';
import type { ProviderId } from '../core/types.js';

export interface AccountStatus {
  loggedIn: boolean;
  /** 화면에 그대로 보여 줄 연결 방식 */
  method: string;
  detail?: string;
}

const LOGIN_TIMEOUT_MS = 10 * 60_000;
const STATUS_TIMEOUT_MS = 30_000;

function run(cli: ResolvedCli, args: string[], timeoutMs: number) {
  return runProcess(cli.command, [...cli.prefixArgs, ...args], { cwd: os.homedir(), env: childEnv(process.env, cli.env), timeoutMs });
}

interface RpcMessage {
  id?: number;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string };
}

/** agy acp 에 JSON-RPC 요청을 차례로 보내고 마지막 응답을 돌려준다. */
export function acpCall(cli: ResolvedCli, cwd: string, calls: { method: string; params: object }[], timeoutMs: number): Promise<RpcMessage> {
  return new Promise((resolve, reject) => {
    const child = spawn(cli.command, [...cli.prefixArgs, 'acp'], { cwd, env: childEnv(process.env, cli.env), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let buf = '';
    let next = 0;
    const send = () => {
      const c = calls[next];
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: next + 1, method: c.method, params: c.params })}\n`);
    };
    const done = (fn: () => void) => {
      clearTimeout(timer);
      child.kill();
      fn();
    };
    const timer = setTimeout(() => done(() => reject(new Error('응답이 없어 멈췄습니다'))), timeoutMs);
    child.on('error', (e) => done(() => reject(e)));
    child.on('exit', (code) => done(() => reject(new Error(`응답 없이 끝났습니다 (종료 코드 ${code})`))));
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      buf += d;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        let msg: RpcMessage;
        try {
          msg = JSON.parse(line) as RpcMessage;
        } catch {
          continue;
        }
        if (msg.id !== next + 1) continue;
        if (msg.error || next === calls.length - 1) return done(() => resolve(msg));
        next++;
        send();
      }
    });
    send();
  });
}

const ACP_INIT = { method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } };

export async function accountStatus(provider: ProviderId, cli: ResolvedCli): Promise<AccountStatus> {
  if (provider === 'codex') {
    const r = await run(cli, ['login', 'status'], STATUS_TIMEOUT_MS);
    const text = `${r.stdout}\n${r.stderr}`;
    if (r.code === 0 && /ChatGPT/i.test(text)) return { loggedIn: true, method: 'ChatGPT 계정 로그인' };
    if (r.code === 0 && /API key/i.test(text)) return { loggedIn: false, method: 'Codex 에 API 키 로그인이 저장돼 있음', detail: '계정 로그인을 다시 해 주세요' };
    return { loggedIn: false, method: '로그인 안 됨' };
  }
  if (provider === 'claude') {
    const r = await run(cli, ['auth', 'status', '--json'], STATUS_TIMEOUT_MS);
    try {
      const s = JSON.parse(r.stdout) as { loggedIn?: boolean; authMethod?: string; subscriptionType?: string };
      if (s.loggedIn && s.authMethod === 'claude.ai') return { loggedIn: true, method: `Claude 계정 로그인${s.subscriptionType ? ` (${s.subscriptionType})` : ''}` };
      if (s.loggedIn) return { loggedIn: true, method: `Claude Console 로그인 (${s.authMethod ?? '알 수 없음'})` };
    } catch {
      /* 아래에서 처리 */
    }
    return { loggedIn: false, method: '로그인 안 됨' };
  }
  const res = await acpCall(cli, os.homedir(), [ACP_INIT, { method: 'session/new', params: { cwd: os.homedir(), mcpServers: [] } }], STATUS_TIMEOUT_MS);
  if (res.result && 'sessionId' in res.result) return { loggedIn: true, method: 'Google 계정 로그인 (Antigravity CLI)' };
  return { loggedIn: false, method: '로그인 안 됨', detail: res.error?.message };
}

/** 브라우저가 열리고 사용자가 로그인하면 끝난다. */
export async function login(provider: ProviderId, cli: ResolvedCli): Promise<void> {
  if (provider === 'gemini') {
    const res = await acpCall(cli, os.homedir(), [ACP_INIT, { method: 'authenticate', params: { methodId: 'oauth-personal' } }], LOGIN_TIMEOUT_MS);
    if (res.error) throw new Error(`Google 로그인에 실패했습니다: ${res.error.message ?? ''}`);
    return;
  }
  const args = provider === 'codex' ? ['login'] : ['auth', 'login', '--claudeai'];
  const r = await run(cli, args, LOGIN_TIMEOUT_MS);
  if (r.code !== 0) throw new Error(`로그인에 실패했습니다: ${(r.stderr || r.stdout).trim().split('\n').at(-1) ?? ''}`);
}
