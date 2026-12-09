// 로그인하면 서버를 띄우는 macOS launchd 사용자 서비스. 판단은 여기 두고 실제 파일·명령은 service-cli.ts 가 넣는다.
export const LABEL = 'local.hotdeal-radar';

export type ServicePaths = { nodePath: string; workDir: string; envFile: string; logPath: string; plistPath: string };
export type ServiceDeps = {
  uid: number;
  run: (cmd: string, args: string[]) => Promise<{ code: number; stdout: string }>;
  writeFile: (path: string, body: string) => Promise<void>;
  removeFile: (path: string) => Promise<void>;
  readFile: (path: string) => Promise<string | null>;
  exists: (path: string) => Promise<boolean>;
  health: () => Promise<boolean>;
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

export async function install(deps: ServiceDeps, paths: ServicePaths): Promise<void> {
  const build = await deps.run('pnpm', ['build']);
  if (build.code !== 0) throw new Error(`빌드 실패(종료 코드 ${build.code}) — 서비스를 바꾸지 않았습니다`);
  await deps.writeFile(paths.plistPath, plistXml(paths));
  await deps.run('launchctl', ['bootout', target(deps)]); // 없으면 실패해도 된다
  const up = await deps.run('launchctl', ['bootstrap', `gui/${deps.uid}`, paths.plistPath]);
  if (up.code !== 0) throw new Error(`launchctl bootstrap 실패(종료 코드 ${up.code})`);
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
