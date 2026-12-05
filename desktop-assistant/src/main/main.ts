import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import electronUpdater from 'electron-updater';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CommandGate } from '../core/commands.js';
import { Session, type SessionDeps } from '../core/engine.js';
import { createProviderCaller } from '../core/providerCaller.js';
import { cliFor, PROVIDER_LABELS, type CliName } from '../core/providers.js';
import { apiKeySecretName, KeyringSecretStore, Redactor } from '../core/secrets.js';
import { ProjectStore } from '../core/store.js';
import { runTool } from '../core/toolRunner.js';
import type { BuildOutput, Project, ProviderChoice, ProviderId } from '../core/types.js';
import { WorkspaceGuard } from '../core/workspace.js';
import { accountStatus, login } from './auth.js';
import { findCli, installCli, requireCli, type CliPaths } from './cli.js';
import { asChoice, asNonEmpty, asProvider, asString } from './validate.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const unpacked = (p: string) => p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
const require = createRequire(import.meta.url);

const userData = () => app.getPath('userData');
const secrets = new KeyringSecretStore('desktop-assistant');
const redactor = new Redactor();
let store: ProjectStore;
let cliPaths: CliPaths;
let win: BrowserWindow | null = null;

const sessions = new Map<string, { session: Session; gate: CommandGate }>();

async function appLog(text: string): Promise<void> {
  const dir = path.join(userData(), 'logs');
  await fs.mkdir(dir, { recursive: true });
  await fs.appendFile(path.join(dir, 'app.log'), `${new Date().toISOString()} ${redactor.redact(text)}\n`);
}

const resolveCli = (name: CliName) => requireCli(name, cliPaths);
const callProvider = () =>
  createProviderCaller({ resolveCli, secrets, redactor, scratchDir: path.join(userData(), 'scratch') });

function depsFor(workspaceDir: string, projectId: string): SessionDeps {
  return {
    store,
    guard: new WorkspaceGuard(workspaceDir, path.join(userData(), 'backups', projectId)),
    callProvider: callProvider(),
    runTool: (toolFile, rows, options) => runTool({ toolFile, rows, options, hostFile: unpacked(path.join(here, 'toolHost.mjs')) }),
  };
}

function attach(session: Session): { session: Session; gate: CommandGate } {
  const gate = new CommandGate(session.deps.guard);
  const proposed = new Set<string>();
  const proposeFromBuild = (p: Project) => {
    const build = p.steps.find((s) => s.id === 'build' && s.status === 'done')?.output as BuildOutput | undefined;
    for (const c of build?.commands ?? []) {
      const key = JSON.stringify(c);
      if (!proposed.has(key)) {
        proposed.add(key);
        gate.propose(c);
      }
    }
  };
  session.onChange((p) => {
    proposeFromBuild(p);
    win?.webContents.send('project:changed', p);
  });
  const entry = { session, gate };
  sessions.set(session.project.id, entry);
  return entry;
}

async function openSession(id: string): Promise<{ session: Session; gate: CommandGate }> {
  const existing = sessions.get(id);
  if (existing) return existing;
  const project = await store.load(id);
  // 실행 중에 앱이 꺼졌으면 다시 열 때 '멈춤'으로 보여 주고 사용자가 이어서 누르게 한다
  const fixed: Project = project.status === 'running'
    ? { ...project, status: 'stopped', steps: project.steps.map((s) => (s.status === 'running' ? { ...s, status: 'pending' } : s)) }
    : project;
  return attach(new Session(fixed, depsFor(fixed.workspaceDir, fixed.id)));
}

type Handler = (...args: unknown[]) => unknown;
function handle(channel: string, fn: Handler): void {
  ipcMain.handle(channel, async (_e, ...args: unknown[]) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (e) {
      const message = redactor.redact(e instanceof Error ? e.message : String(e));
      await appLog(`${channel} 실패: ${message}`).catch(() => undefined);
      return { ok: false, error: message };
    }
  });
}

const PROVIDERS: ProviderId[] = ['codex', 'claude', 'gemini'];
const TEST_SCHEMA = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false };

async function providerStatus(provider: ProviderId) {
  const accountCli = cliFor({ provider, auth: 'account' });
  const keyCli = cliFor({ provider, auth: 'apiKey' });
  const accCli = findCli(accountCli, cliPaths);
  const account = accCli ? await accountStatus(provider, accCli).catch((e: Error) => ({ loggedIn: false, method: '확인 실패', detail: e.message })) : null;
  return {
    provider,
    labels: PROVIDER_LABELS[provider],
    account: { cli: accountCli, installed: Boolean(accCli), status: account },
    apiKey: { cli: keyCli, installed: Boolean(findCli(keyCli, cliPaths)), saved: Boolean(await secrets.get(apiKeySecretName(provider))) },
  };
}

function registerIpc(): void {
  handle('providers:status', () => Promise.all(PROVIDERS.map(providerStatus)));
  handle('providers:install', async (cli) => {
    const name = asString(cli) as CliName;
    if (!['codex', 'claude', 'agy', 'gemini'].includes(name)) throw new Error('알 수 없는 프로그램입니다');
    await installCli(name, cliPaths, (line) => win?.webContents.send('install:log', redactor.redact(line)));
    return providerStatus(PROVIDERS.find((p) => cliFor({ provider: p, auth: 'account' }) === name || cliFor({ provider: p, auth: 'apiKey' }) === name)!);
  });
  handle('providers:login', async (provider) => {
    const p = asProvider(provider);
    await login(p, resolveCli(cliFor({ provider: p, auth: 'account' })));
    return providerStatus(p);
  });
  handle('providers:saveKey', async (provider, key) => {
    const p = asProvider(provider);
    await secrets.set(apiKeySecretName(p), asNonEmpty(key, 'API 키'));
    return providerStatus(p);
  });
  handle('providers:deleteKey', async (provider) => {
    const p = asProvider(provider);
    await secrets.delete(apiKeySecretName(p));
    return providerStatus(p);
  });
  handle('providers:test', async (choice) => {
    const c = asChoice(choice);
    const dir = path.join(userData(), 'scratch', 'connection-test');
    await fs.mkdir(dir, { recursive: true });
    const res = await callProvider()(
      { step: 'plan', prompt: '연결 확인입니다. ok 를 true 로 답하세요.', schema: TEST_SCHEMA, choice: c, cwd: dir },
      new AbortController().signal,
    );
    const label = c.auth === 'account' ? PROVIDER_LABELS[c.provider].account : PROVIDER_LABELS[c.provider].apiKey;
    if (!res.ok) throw new Error(`${label} 연결 실패: ${res.failure.message}`);
    await appLog(`연결 확인 성공: ${label}`);
    return { label };
  });

  handle('projects:list', () => store.list());
  handle('projects:create', async (input) => {
    const o = input as Record<string, unknown>;
    const workspaceDir = asNonEmpty(o?.workspaceDir, '작업 폴더');
    const inputFile = asNonEmpty(o?.inputFile, '예시 파일');
    await fs.access(inputFile);
    await fs.mkdir(workspaceDir, { recursive: true });
    const draft = { name: asNonEmpty(o?.name, '이름'), workspaceDir, request: asNonEmpty(o?.request, '하고 싶은 일'), inputFile, provider: asChoice(o?.provider) };
    const id = randomUUID();
    const { session: s } = attach(await Session.create({ ...draft, id }, depsFor(workspaceDir, id)));
    void s.start();
    return s.project;
  });
  handle('projects:open', async (id) => (await openSession(asString(id))).session.project);
  handle('projects:export', async (id) => {
    const pid = asString(id);
    const res = await dialog.showSaveDialog(win!, { defaultPath: `${pid}.json`, filters: [{ name: '프로젝트', extensions: ['json'] }] });
    if (res.canceled || !res.filePath) return null;
    await store.exportTo(pid, res.filePath);
    return res.filePath;
  });

  handle('session:start', async (id) => void (await openSession(asString(id))).session.start());
  handle('session:stop', async (id) => (await openSession(asString(id))).session.stop());
  handle('session:changeConditions', async (id, text) => (await openSession(asString(id))).session.changeConditions(asNonEmpty(text, '조건')));
  handle('session:ask', async (id, q) => (await openSession(asString(id))).session.ask(asNonEmpty(q, '질문')));
  handle('session:resume', async (id, choice) => {
    const { session } = await openSession(asString(id));
    void session.resume(asChoice(choice));
  });
  handle('session:rerun', async (id, file) => (await openSession(asString(id))).session.rerun(asNonEmpty(file, '입력 파일')));
  handle('session:changes', async (id) => (await openSession(asString(id))).session.deps.guard.listChangeSets());
  handle('session:restore', async (id, changeSetId) => (await openSession(asString(id))).session.deps.guard.restore(asString(changeSetId)));

  handle('commands:list', async (id) => (await openSession(asString(id))).gate.list());
  handle('commands:approve', async (id, cmdId) => {
    const { gate } = await openSession(asString(id));
    gate.approve(asString(cmdId));
    return gate.run(asString(cmdId));
  });
  handle('commands:reject', async (id, cmdId) => (await openSession(asString(id))).gate.reject(asString(cmdId)));

  handle('dialog:pickFile', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: 'CSV 파일', extensions: ['csv'] }] });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('dialog:pickFolder', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('shell:showFile', async (file) => shell.showItemInFolder(asString(file)));
  handle('app:examples', async () => {
    const dir = unpacked(path.join(here, '..', 'examples'));
    return (await fs.readdir(dir)).filter((f) => f.endsWith('.csv')).map((f) => path.join(dir, f));
  });
  handle('app:defaultWorkspace', () => (process.env.DA_USER_DATA ? path.join(userData(), '작업') : path.join(app.getPath('documents'), '개발 비서')));
  handle('app:version', () => app.getVersion());
  handle('update:install', () => electronUpdater.autoUpdater.quitAndInstall());
}

function setupUpdates(): void {
  if (!app.isPackaged) return;
  const { autoUpdater } = electronUpdater;
  autoUpdater.autoDownload = true;
  autoUpdater.on('update-downloaded', (info) => win?.webContents.send('update:ready', info.version));
  autoUpdater.on('error', (e) => void appLog(`업데이트 확인 실패: ${e.message}`));
  void autoUpdater.checkForUpdates().catch((e: Error) => appLog(`업데이트 확인 실패: ${e.message}`));
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: '개발 비서',
    backgroundColor: '#f6f1e7',
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  void win.loadFile(path.join(here, 'renderer', 'index.html'));
  win.on('closed', () => {
    win = null;
  });
}

// 데이터 위치를 바꾼다(자동 화면 검사·휴대용 실행). 설정하지 않으면 운영체제 기본 위치.
if (process.env.DA_USER_DATA) app.setPath('userData', process.env.DA_USER_DATA);

app.whenReady().then(() => {
  store = new ProjectStore(path.join(userData(), 'projects'), redactor);
  cliPaths = { appCliDir: path.join(userData(), 'cli'), npmCli: unpacked(path.join(path.dirname(require.resolve('npm/package.json')), 'bin', 'npm-cli.js')) };
  registerIpc();
  createWindow();
  setupUpdates();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Cmd+Q·업데이트 설치처럼 창 닫힘 없이 끝나는 경로에서도 실행 중인 AI CLI 를 남기지 않는다(사용량 낭비 방지)
const stopAll = () => {
  for (const { session } of sessions.values()) session.stop();
};
// 화면은 저장보다 먼저 바뀌므로, 결과를 본 직후 끄더라도 남은 저장을 마치고 끝낸다(오래 걸리면 기다리지 않는다)
const QUIT_SAVE_WAIT_MS = 5_000;
let savedBeforeQuit = false;
app.on('before-quit', (event) => {
  stopAll();
  if (savedBeforeQuit) return;
  event.preventDefault();
  const flushed = Promise.all([...sessions.values()].map(({ session }) => session.flush()));
  void Promise.race([flushed, new Promise((r) => setTimeout(r, QUIT_SAVE_WAIT_MS))]).finally(() => {
    savedBeforeQuit = true;
    app.quit();
  });
});
app.on('window-all-closed', () => {
  stopAll();
  if (process.platform !== 'darwin') app.quit();
});
