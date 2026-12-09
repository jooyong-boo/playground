import { execFile } from 'node:child_process';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { loadConfig } from './config.js';
import { LABEL, install, status, uninstall, type ServiceDeps, type ServicePaths } from './service.js';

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
const config = loadConfig(process.env);

const deps: ServiceDeps = {
  uid: process.getuid!(),
  run: (cmd, args) =>
    new Promise((done) => {
      execFile(cmd, args, { cwd: workDir }, (error, stdout) => {
        done({ code: error ? Number((error as NodeJS.ErrnoException & { code?: unknown }).code) || 1 : 0, stdout });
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
  health: () =>
    fetch(`http://${config.HOST}:${config.PORT}/healthz`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false),
};

const command = process.argv[2];
try {
  if (command === 'install') {
    await install(deps, paths);
    console.log(`설치함: ${paths.plistPath}\n로그: ${paths.logPath}`);
  } else if (command === 'uninstall') {
    await uninstall(deps, paths);
    console.log('제거함 (DB·.env·로그는 남겨 둠)');
  } else if (command === 'status') {
    console.log((await status(deps, paths)).join('\n'));
  } else {
    console.error('사용법: service-cli.ts install | uninstall | status');
    process.exitCode = 2;
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
