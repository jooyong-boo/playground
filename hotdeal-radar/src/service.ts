// 로그인하면 서버를 띄우는 macOS launchd 사용자 서비스. 판단은 여기 두고 실제 파일·명령은 service-cli.ts 가 넣는다.
export const LABEL = 'local.hotdeal-radar';

export type ServicePaths = { nodePath: string; workDir: string; envFile: string; logPath: string; plistPath: string };
export type ServiceDeps = {
  uid: number;
  run: (cmd: string, args: string[]) => Promise<{ code: number; stdout: string; stderr?: string }>;
  writeFile: (path: string, body: string) => Promise<void>;
  removeFile: (path: string) => Promise<void>;
  readFile: (path: string) => Promise<string | null>;
  exists: (path: string) => Promise<boolean>;
  health: () => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const str = (s: string) => `<string>${esc(s)}</string>`;

export function plistXml(p: ServicePaths): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${str(LABEL)}
  <key>ProgramArguments</key>
  <array>
    ${str(p.nodePath)}
    ${str(`--env-file-if-exists=${p.envFile}`)}
    ${str('dist/index.js')}
  </array>
  <key>WorkingDirectory</key>
  ${str(p.workDir)}
  <key>StandardOutPath</key>
  ${str(p.logPath)}
  <key>StandardErrorPath</key>
  ${str(p.logPath)}
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>30</integer>
</dict>
</plist>
`;
}

const target = (deps: ServiceDeps) => `gui/${deps.uid}/${LABEL}`;

const WAIT_STEPS = 10;
const WAIT_MS = 500;
const BOOTSTRAP_TRIES = 3;
const pause = (deps: ServiceDeps, ms: number) => (deps.sleep ?? ((t) => new Promise((r) => setTimeout(r, t))))(ms);
const detail = (r: { code: number; stderr?: string }) => `종료 코드 ${r.code}${r.stderr?.trim() ? `: ${r.stderr.trim()}` : ''}`;

export async function install(deps: ServiceDeps, paths: ServicePaths): Promise<void> {
  // tsconfig.build.json 의 noEmitOnError 라 빌드가 실패하면 dist/ 도 그대로다.
  const build = await deps.run('pnpm', ['build']);
  if (build.code !== 0) throw new Error(`빌드 실패(${detail(build)}) — 서비스를 바꾸지 않았습니다`);
  await deps.writeFile(paths.plistPath, plistXml(paths));
  await deps.run('launchctl', ['bootout', target(deps)]); // 없으면 실패해도 된다
  // bootout 은 비동기로 끝난다. 다 내려가기 전에 bootstrap 하면 "5: Input/output error" 가 난다.
  for (let i = 0; i < WAIT_STEPS && (await deps.run('launchctl', ['print', target(deps)])).code === 0; i += 1) await pause(deps, WAIT_MS);
  let up = await deps.run('launchctl', ['bootstrap', `gui/${deps.uid}`, paths.plistPath]);
  for (let i = 1; i < BOOTSTRAP_TRIES && up.code !== 0; i += 1) {
    await pause(deps, WAIT_MS * 2);
    up = await deps.run('launchctl', ['bootstrap', `gui/${deps.uid}`, paths.plistPath]);
  }
  if (up.code !== 0) throw new Error(`서비스가 내려간 상태입니다 — launchctl bootstrap 실패(${detail(up)}). pnpm service:install 을 다시 실행하세요`);
}

export async function uninstall(deps: ServiceDeps, paths: ServicePaths): Promise<void> {
  await deps.run('launchctl', ['bootout', target(deps)]);
  await deps.removeFile(paths.plistPath);
}

export async function status(deps: ServiceDeps, paths: ServicePaths): Promise<string[]> {
  const printed = await deps.run('launchctl', ['print', target(deps)]);
  const lines: string[] = [];
  if (printed.code !== 0) {
    lines.push('서비스: 등록 안 됨 (pnpm service:install 로 설치)');
  } else {
    const pid = printed.stdout.match(/\bpid = (\d+)/)?.[1];
    lines.push(`서비스: 등록됨, ${pid ? `pid ${pid}` : '실행 중 아님'}`);
  }
  lines.push((await deps.health()) ? 'healthz 정상' : 'healthz 응답 없음');
  const plist = await deps.readFile(paths.plistPath);
  const nodePath = plist?.match(/<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]+)<\/string>/)?.[1];
  if (nodePath && !(await deps.exists(nodePath))) {
    lines.push(`node 경로가 없습니다: ${nodePath} — node 버전을 바꿨다면 pnpm service:install 을 다시 실행하세요`);
  }
  return lines;
}

// ---- 메뉴바 앱(tray/)이 그리는 메뉴. 앱은 이 JSON 을 그리기만 한다.
export type TrayStatus = { sources: { id: string; enabled: boolean; state: string }[] };
export type TrayRecent = { title: string; payable: number | null; url: string | null };
export type TrayItem = { label: string; action?: 'install' | 'start' | 'stop' | 'quit'; url?: string; enabled?: boolean } | { separator: true };
export type TrayMenu = { title: string; items: TrayItem[] };

const SEP: TrayItem = { separator: true };
const QUIT: TrayItem = { label: '앱 종료 (수집은 계속)', action: 'quit' };
const RECENT_SHOWN = 10;

function statusLabel(installed: boolean, status: TrayStatus | null): string {
  if (!installed) return '설치 안 됨';
  if (!status) return '꺼짐';
  const failing = status.sources.filter((source) => source.state !== 'ok').length;
  return failing === 0 ? '정상' : `오류 출처 ${failing}개`;
}

function recentItems(recent: TrayRecent[]): TrayItem[] {
  if (recent.length === 0) return [{ label: '최근 알림 없음', enabled: false }];
  return recent.slice(0, RECENT_SHOWN).map((deal) => {
    const label = deal.payable === null ? deal.title : `${deal.title} · ${deal.payable.toLocaleString('ko-KR')}원`;
    // 글쓴이가 정한 주소라 file:·앱 전용 스킴은 열지 않는다.
    return deal.url && /^https?:\/\//i.test(deal.url) ? { label, url: deal.url } : { label, enabled: false };
  });
}

export function trayMenu(input: { installed: boolean; status: TrayStatus | null; recent: TrayRecent[]; statusUrl: string }): TrayMenu {
  const title = `핫딜 레이더: ${statusLabel(input.installed, input.status)}`;
  const head: TrayItem = { label: title, enabled: false };
  if (!input.installed) return { title, items: [head, SEP, { label: '서비스 설치', action: 'install' }, SEP, QUIT] };
  const controls: TrayItem[] = input.status
    ? [{ label: '끄기', action: 'stop' }, { label: '/status 열기', url: input.statusUrl }]
    : [{ label: '켜기', action: 'start' }];
  return { title, items: [head, SEP, ...recentItems(input.recent), SEP, ...controls, SEP, QUIT] };
}

export async function start(deps: ServiceDeps, paths: ServicePaths): Promise<void> {
  if (!(await deps.exists(paths.plistPath))) throw new Error('서비스가 설치돼 있지 않습니다 — 먼저 설치하세요');
  const up = await deps.run('launchctl', ['bootstrap', `gui/${deps.uid}`, paths.plistPath]);
  if (up.code !== 0) throw new Error(`launchctl bootstrap 실패(${detail(up)})`);
}

export async function stop(deps: ServiceDeps): Promise<void> {
  await deps.run('launchctl', ['bootout', target(deps)]);
}
