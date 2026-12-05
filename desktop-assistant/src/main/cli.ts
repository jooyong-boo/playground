// 제공자 CLI 찾기·설치. Finder·시작 메뉴로 띄운 앱은 셸 PATH 를 받지 못하므로 알려진 설치 위치를 직접 찾는다.
// 설치는 각 제공자가 공식 문서에 적은 방식만 쓴다(2026-12-06 확인).
//   Claude Code: https://claude.ai/install.sh · install.ps1 (code.claude.com/docs/en/setup)
//   Antigravity CLI: https://antigravity.google/cli/install.sh · install.ps1 (antigravity.google/docs/cli/install)
//   Codex: npm @openai/codex · Gemini CLI: npm @google/gemini-cli (둘 다 설치 스크립트 없음 → 앱에 든 npm 으로 설치)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runProcess } from '../core/agentProcess.js';
import { childEnv, type CliName, type ResolvedCli } from '../core/providers.js';

const isWin = process.platform === 'win32';
const exe = (n: string) => (isWin ? `${n}.exe` : n);

export interface CliPaths {
  /** 앱이 npm 으로 설치하는 곳 (userData/cli) */
  appCliDir: string;
  /** 앱에 든 npm 의 npm-cli.js */
  npmCli: string;
}

const NPM_PACKAGES: Partial<Record<CliName, { pkg: string; entry: string }>> = {
  codex: { pkg: '@openai/codex', entry: 'bin/codex.js' },
  gemini: { pkg: '@google/gemini-cli', entry: 'bundle/gemini.js' },
};

const INSTALLERS: Partial<Record<CliName, { sh: string; ps1: string }>> = {
  claude: { sh: 'https://claude.ai/install.sh', ps1: 'https://claude.ai/install.ps1' },
  agy: { sh: 'https://antigravity.google/cli/install.sh', ps1: 'https://antigravity.google/cli/install.ps1' },
};

function nativeCandidates(name: CliName): string[] {
  const home = os.homedir();
  const local = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
  const common = [path.join(home, '.local', 'bin', exe(name))];
  if (isWin) {
    if (name === 'agy') common.push(path.join(local, 'agy', 'bin', 'agy.exe'));
  } else {
    common.push(`/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`);
  }
  return common;
}

function electronNode(): Record<string, string> {
  return process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {};
}

/** 실행할 수 있는 CLI 를 찾는다. 앱이 설치한 것 → 공식 설치 위치 → PATH 순. 없으면 null. */
export function findCli(name: CliName, p: CliPaths): ResolvedCli | null {
  // 자동 화면 검사: 가짜 CLI 스크립트를 앱에 든 Node 로 실행한다(셸 래퍼가 없는 Windows 에서도 돈다)
  const fake = process.env.DA_FAKE_CLI;
  if (fake && fs.existsSync(fake)) return { command: process.execPath, prefixArgs: [fake, name], env: electronNode() };
  // 다른 위치의 CLI 를 쓰고 싶을 때(실제 요청 수 세기 등) DA_CLI_DIR 을 먼저 본다
  const custom = process.env.DA_CLI_DIR && path.join(process.env.DA_CLI_DIR, exe(name));
  if (custom && fs.existsSync(custom)) return { command: custom, prefixArgs: [] };
  const npm = NPM_PACKAGES[name];
  // npm 으로 깔린 CLI 는 .cmd·셸 스크립트 대신 JS 진입점을 앱에 든 Node 로 직접 실행한다(셸을 거치지 않아 입력이 명령으로 해석되지 않는다)
  const npmRoots = [p.appCliDir, ...(isWin && process.env.APPDATA ? [path.join(process.env.APPDATA, 'npm')] : [])];
  for (const root of npm ? npmRoots : []) {
    const entry = path.join(root, 'node_modules', npm!.pkg, npm!.entry);
    if (fs.existsSync(entry)) return { command: process.execPath, prefixArgs: [entry], env: electronNode() };
  }
  for (const c of nativeCandidates(name)) if (fs.existsSync(c)) return { command: c, prefixArgs: [] };
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    const c = path.join(dir, exe(name));
    if (dir && fs.existsSync(c)) return { command: c, prefixArgs: [] };
  }
  return null;
}

export function requireCli(name: CliName, p: CliPaths): ResolvedCli {
  const cli = findCli(name, p);
  if (!cli) throw new Error(`${name} 프로그램이 설치돼 있지 않습니다. 연결 화면에서 [설치]를 눌러 주세요.`);
  return cli;
}

/** 공식 방식으로 설치한다. 진행 글은 onLog 로 흘린다. */
export async function installCli(name: CliName, p: CliPaths, onLog: (line: string) => void): Promise<void> {
  const npm = NPM_PACKAGES[name];
  const env = childEnv(process.env, electronNode());
  if (npm) {
    fs.mkdirSync(p.appCliDir, { recursive: true });
    const res = await runProcess(
      process.execPath,
      [p.npmCli, 'install', '--prefix', p.appCliDir, '--ignore-scripts', '--no-audit', '--no-fund', `${npm.pkg}@latest`],
      { cwd: p.appCliDir, env, timeoutMs: 15 * 60_000, onOutput: (c) => onLog(c) },
    );
    if (res.code !== 0) throw new Error(`설치하지 못했습니다: ${res.stderr.trim().split('\n').at(-1) ?? ''}`);
    return;
  }
  const inst = INSTALLERS[name];
  if (!inst) throw new Error(`${name} 설치 방법이 없습니다`);
  const [command, args] = isWin
    ? ['powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `irm ${inst.ps1} | iex`]]
    : ['/bin/bash', ['-c', `curl -fsSL ${inst.sh} | bash`]];
  const res = await runProcess(command, args, { cwd: os.homedir(), env, timeoutMs: 15 * 60_000, onOutput: (c) => onLog(c) });
  if (res.code !== 0) throw new Error(`설치하지 못했습니다: ${res.stderr.trim().split('\n').at(-1) ?? ''}`);
}
