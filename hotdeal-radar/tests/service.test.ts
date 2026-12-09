import { describe, expect, it, vi } from 'vitest';
import { LABEL, install, plistXml, status, uninstall, type ServiceDeps, type ServicePaths } from '../src/service.js';

const paths: ServicePaths = {
  nodePath: '/Users/me/.nvm/versions/node/v24.15.0/bin/node',
  workDir: '/Users/me/hotdeal-radar',
  envFile: '/Users/me/hotdeal-radar/.env',
  logPath: '/Users/me/hotdeal-radar/data/service.log',
  plistPath: `/Users/me/Library/LaunchAgents/${LABEL}.plist`,
};

function fakeDeps(over: Partial<ServiceDeps> = {}) {
  const files = new Map<string, string>();
  const calls: string[] = [];
  const deps: ServiceDeps = {
    uid: 501,
    run: vi.fn(async (cmd: string, args: string[]) => {
      calls.push([cmd, ...args].join(' '));
      if (args[0] === 'print') return { code: 0, stdout: `${LABEL} = {\n\tstate = running\n\tpid = 4242\n}` };
      return { code: 0, stdout: '' };
    }),
    writeFile: vi.fn(async (p: string, b: string) => void files.set(p, b)),
    removeFile: vi.fn(async (p: string) => void files.delete(p)),
    readFile: vi.fn(async (p: string) => files.get(p) ?? null),
    exists: vi.fn(async (p: string) => files.has(p) || p === paths.nodePath),
    health: vi.fn(async () => true),
    ...over,
  };
  return { deps, files, calls };
}

describe('launchd 서비스', () => {
  it('[task:hotdeal-radar-service:T-01] 설치는 빌드 뒤 node 절대 경로·작업 폴더·.env·로그·RunAtLoad·KeepAlive 가 든 plist 를 만든다', async () => {
    const xml = plistXml(paths);
    expect(xml).toContain(`<string>${LABEL}</string>`);
    expect(xml).toContain(`<string>${paths.nodePath}</string>`);
    expect(xml).toContain(`<string>--env-file-if-exists=${paths.envFile}</string>`);
    expect(xml).toContain('<string>dist/index.js</string>');
    expect(xml).toMatch(/<key>WorkingDirectory<\/key>\s*<string>\/Users\/me\/hotdeal-radar<\/string>/);
    expect(xml).toMatch(/<key>StandardOutPath<\/key>\s*<string>[^<]*service\.log<\/string>/);
    expect(xml).toMatch(/<key>StandardErrorPath<\/key>\s*<string>[^<]*service\.log<\/string>/);
    expect(xml).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(xml).toMatch(/<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>/);

    const { deps, files, calls } = fakeDeps();
    await install(deps, paths);
    expect(calls[0]).toMatch(/^pnpm build|^npm run build/);
    expect(files.get(paths.plistPath)).toBe(xml);
  });

  it('[task:hotdeal-radar-service:T-02] 다시 설치하면 내리고 한 번만 올리고, 제거는 서비스와 plist 만 지운다', async () => {
    const { deps, files, calls } = fakeDeps();
    await install(deps, paths);
    await install(deps, paths);
    const launchctl = calls.filter((c) => c.startsWith('launchctl'));
    expect(launchctl).toEqual([
      `launchctl bootout gui/501/${LABEL}`,
      `launchctl bootstrap gui/501 ${paths.plistPath}`,
      `launchctl bootout gui/501/${LABEL}`,
      `launchctl bootstrap gui/501 ${paths.plistPath}`,
    ]);

    calls.length = 0;
    await uninstall(deps, paths);
    expect(calls).toEqual([`launchctl bootout gui/501/${LABEL}`]);
    expect(files.has(paths.plistPath)).toBe(false);
    expect(deps.removeFile).toHaveBeenCalledTimes(1);
    expect(deps.removeFile).toHaveBeenCalledWith(paths.plistPath);
  });

  it('[task:hotdeal-radar-service:T-03] 상태는 등록 여부·pid·healthz 를 보여 주고, node 경로가 사라졌으면 다시 설치하라고 한다', async () => {
    const ok = fakeDeps();
    await install(ok.deps, paths);
    const lines = (await status(ok.deps, paths)).join('\n');
    expect(lines).toContain('등록됨');
    expect(lines).toContain('pid 4242');
    expect(lines).toContain('healthz 정상');
    expect(lines).not.toContain('다시 설치');

    const gone = fakeDeps({ health: vi.fn(async () => false) });
    await install(gone.deps, paths);
    gone.deps.exists = vi.fn(async (p: string) => p !== paths.nodePath);
    const goneLines = (await status(gone.deps, paths)).join('\n');
    expect(goneLines).toContain('healthz 응답 없음');
    expect(goneLines).toContain(`node 경로가 없습니다: ${paths.nodePath}`);
    expect(goneLines).toContain('service:install 을 다시 실행');

    const none = fakeDeps({ run: vi.fn(async () => ({ code: 113, stdout: '' })) });
    expect((await status(none.deps, paths)).join('\n')).toContain('등록 안 됨');
  });
});
