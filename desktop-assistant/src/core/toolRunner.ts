import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { killTree } from './agentProcess.js';
import type { ToolRow } from './types.js';

export interface ToolRunOptions {
  toolFile: string;
  rows: Record<string, string>[];
  options: Record<string, unknown>;
  timeoutMs?: number;
  /** Electron 안에서는 앱 실행 파일을 Node 로 쓴다(ELECTRON_RUN_AS_NODE). */
  node?: { command: string; env?: Record<string, string> };
  hostFile?: string;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_HEAP_MB = 512;
const MAX_OUTPUT_CHARS = 20_000_000;

export function defaultToolHost(): string {
  return fileURLToPath(new URL('./toolHost.mjs', import.meta.url));
}

function defaultNode(): { command: string; env: Record<string, string> } {
  const env: Record<string, string> = { LANG: process.env.LANG ?? 'C.UTF-8' };
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  return { command: process.execPath, env };
}

/** 만든 도구를 권한이 막힌 별도 프로세스에서 실행한다. AI 는 부르지 않는다. */
export function runTool(o: ToolRunOptions): Promise<ToolRow[]> {
  const host = o.hostFile ?? defaultToolHost();
  const node = o.node ?? defaultNode();
  const marker = `@@도구결과-${randomUUID()}@@`;
  const args = ['--permission', `--allow-fs-read=${host}`, `--allow-fs-read=${o.toolFile}`, `--max-old-space-size=${MAX_HEAP_MB}`, host, o.toolFile, marker];
  return new Promise((resolve, reject) => {
    const child = spawn(node.command, args, {
      env: node.env ?? {},
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    let out = '';
    let err = '';
    const tooMuch = () => {
      if (child.pid) killTree(child.pid);
      reject(new Error('도구가 너무 많은 내용을 출력해 멈췄습니다'));
    };
    child.stdout.setEncoding('utf8').on('data', (d: string) => ((out += d).length > MAX_OUTPUT_CHARS ? tooMuch() : undefined));
    child.stderr.setEncoding('utf8').on('data', (d: string) => ((err += d).length > MAX_OUTPUT_CHARS ? tooMuch() : undefined));
    const timer = setTimeout(() => {
      if (child.pid) killTree(child.pid);
      reject(new Error('도구 실행이 너무 오래 걸려 멈췄습니다'));
    }, o.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', () => {
      clearTimeout(timer);
      const line = out.split('\n').find((l) => l.startsWith(marker));
      if (!line) return reject(new Error(`도구가 결과를 내지 못했습니다. ${err.trim().split('\n').at(-1) ?? ''}`));
      let res: { ok: true; rows: ToolRow[] } | { ok: false; error: string };
      try {
        res = JSON.parse(line.slice(marker.length));
      } catch {
        return reject(new Error('도구가 낸 결과를 읽을 수 없습니다'));
      }
      if (res.ok && Array.isArray(res.rows)) resolve(res.rows);
      else if (res.ok) reject(new Error('도구가 낸 결과를 읽을 수 없습니다'));
      else reject(new Error(`도구 실행 중 오류: ${res.error}`));
    });
    child.stdin.end(JSON.stringify({ rows: o.rows, options: o.options }));
  });
}
