import { spawn } from 'node:child_process';

export interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
  aborted: boolean;
}

export interface ProcessOptions {
  cwd: string;
  env: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs?: number;
  onOutput?: (chunk: string, write: (s: string) => void) => void;
  /** 로그인 확인 질문처럼 실행 중 표준입력에 답해야 할 때만 켠다. */
  keepStdin?: boolean;
}

const KILL_GRACE_MS = 3_000;
const MAX_CAPTURE = 8 * 1024 * 1024;

/** 자식과 그 자식들(트리)을 끝낸다. 제공자 CLI 는 하위 프로세스를 띄우므로 트리 단위로 끊는다. */
export function killTree(pid: number): void {
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    return;
  }
  const send = (sig: NodeJS.Signals) => {
    try {
      process.kill(-pid, sig);
    } catch {
      /* 이미 끝남 */
    }
  };
  send('SIGTERM');
  setTimeout(() => send('SIGKILL'), KILL_GRACE_MS).unref();
}

export function runProcess(command: string, args: string[], opts: ProcessOptions): Promise<ProcessResult> {
  return new Promise((resolve) => {
    const interactive = Boolean(opts.keepStdin);
    const child = spawn(command, args, {
      cwd: opts.cwd,
      env: opts.env,
      // stdin 을 열어 두면 codex exec 가 추가 입력을 기다린다(실측). 답할 일이 없으면 닫는다.
      stdio: [interactive ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let aborted = false;
    let settled = false;
    const write = (s: string) => child.stdin?.write(s);
    const cap = (cur: string, add: string) => (cur.length > MAX_CAPTURE ? cur : cur + add);
    child.stdout?.setEncoding('utf8').on('data', (d: string) => {
      stdout = cap(stdout, d);
      opts.onOutput?.(d, write);
    });
    child.stderr?.setEncoding('utf8').on('data', (d: string) => {
      stderr = cap(stderr, d);
      opts.onOutput?.(d, write);
    });
    const stop = () => {
      aborted = true;
      if (child.pid) killTree(child.pid);
    };
    if (opts.signal?.aborted) stop();
    opts.signal?.addEventListener('abort', stop, { once: true });
    const timer = opts.timeoutMs ? setTimeout(stop, opts.timeoutMs) : undefined;
    const finish = (code: number | null, extraErr = '') => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', stop);
      resolve({ code, stdout, stderr: stderr + extraErr, aborted });
    };
    child.on('error', (e) => finish(null, `\n실행하지 못했습니다: ${e.message}`));
    child.on('close', (code) => finish(code));
  });
}
