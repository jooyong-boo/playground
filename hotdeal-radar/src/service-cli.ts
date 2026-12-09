import { execFile } from 'node:child_process';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { loadConfig } from './config.js';
import { LABEL, install, start, status, stop, trayMenu, uninstall, type ServiceDeps, type ServicePaths, type TrayRecent, type TrayStatus } from './service.js';

const workDir = resolve(import.meta.dirname, '..');
const envFile = join(workDir, '.env');
const paths: ServicePaths = {
  nodePath: process.execPath,
  workDir,
  envFile,
  logPath: join(workDir, 'data', 'service.log'),
  plistPath: join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`),
};

const exists = (p: string) => access(p).then(() => true, () => false);
if (await exists(envFile)) process.loadEnvFile(envFile);
// 설정이 깨져 있어도 uninstall·stop 은 돼야 하므로 서버 주소만 따로, 실패하면 기본값으로 읽는다.
let base = 'http://127.0.0.1:8787';
try {
  const config = loadConfig(process.env);
  base = `http://${config.HOST.includes(':') ? `[${config.HOST}]` : config.HOST}:${config.PORT}`;
} catch (error) {
  console.error(`설정 오류 — 기본 주소로 확인합니다: ${(error as Error).message}`);
}

const deps: ServiceDeps = {
  uid: process.getuid!(),
  run: (cmd, args) =>
    new Promise((done) => {
      // 메뉴바 앱에서 실행되면 PATH 가 짧아 pnpm 을 못 찾으므로 node 옆 폴더를 앞에 둔다.
      const env = { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH ?? '/usr/bin:/bin'}` };
      execFile(cmd, args, { cwd: workDir, env }, (error, stdout, stderr) => {
        done({ code: error ? Number((error as NodeJS.ErrnoException & { code?: unknown }).code) || 1 : 0, stdout, stderr });
      });
    }),
  writeFile: async (p, body) => {
    await mkdir(dirname(p), { recursive: true });
    await mkdir(dirname(paths.logPath), { recursive: true });
    await writeFile(p, body);
  },
  removeFile: (p) => rm(p, { force: true }),
  readFile: (p) => readFile(p, 'utf8').catch(() => null),
  exists,
  health: () => getJson('/healthz').then((body) => body !== null),
};

function getJson<T>(path: string): Promise<T | null> {
  return fetch(`${base}${path}`, { signal: AbortSignal.timeout(2000) }).then(
    (r) => (r.ok ? (r.json() as Promise<T>) : null),
    () => null,
  );
}

const command = process.argv[2];
try {
  if (command === 'install') {
    await install(deps, paths);
    console.log(`설치함: ${paths.plistPath}\n로그: ${paths.logPath}`);
  } else if (command === 'uninstall') {
    await uninstall(deps, paths);
    console.log('제거함 (DB·.env·로그는 남겨 둠)');
  } else if (command === 'start') {
    await start(deps, paths);
  } else if (command === 'stop') {
    await stop(deps);
  } else if (command === 'tray') {
    const [installed, state, recent] = await Promise.all([
      exists(paths.plistPath),
      getJson<TrayStatus>('/status'),
      getJson<{ items: TrayRecent[] }>('/recent'),
    ]);
    console.log(JSON.stringify(trayMenu({ installed, status: state, recent: recent?.items ?? [], statusUrl: `${base}/status` })));
  } else if (command === 'status') {
    console.log((await status(deps, paths)).join('\n'));
  } else {
    console.error('사용법: service-cli.ts install | uninstall | status | start | stop | tray');
    process.exitCode = 2;
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
