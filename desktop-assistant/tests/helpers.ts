import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Session, type SessionDeps } from '../src/core/engine.js';
import { createProviderCaller } from '../src/core/providerCaller.js';
import type { CliName } from '../src/core/providers.js';
import { Redactor, type SecretStore } from '../src/core/secrets.js';
import { ProjectStore } from '../src/core/store.js';
import { runTool } from '../src/core/toolRunner.js';
import { WorkspaceGuard } from '../src/core/workspace.js';
import type { ProviderChoice } from '../src/core/types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const FAKE_CLI = path.join(here, 'fixtures', 'fake-cli.mjs');
export const EXAMPLES = path.join(here, '..', 'examples');
export const SAMPLE = path.join(EXAMPLES, '주문-예시.csv');
export const SAMPLE2 = path.join(EXAMPLES, '주문-새파일.csv');
export const TODAY = '2026-12-06';

export async function tempDir(prefix: string): Promise<string> {
  return fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `da-${prefix}-`)));
}

export class MemorySecretStore implements SecretStore {
  readonly values = new Map<string, string>();
  async get(name: string) {
    return this.values.get(name) ?? null;
  }
  async set(name: string, value: string) {
    this.values.set(name, value);
  }
  async delete(name: string) {
    this.values.delete(name);
  }
}

export interface Harness {
  root: string;
  workspace: string;
  appData: string;
  fakeLog: string;
  store: ProjectStore;
  deps: SessionDeps;
  calls(): Promise<{ bin: string; step: string; pid: number; keyVarsPresent: string[]; prompt: string; args: string[] }[]>;
  newSession(provider?: ProviderChoice): Promise<Session>;
  setMode(mode: string): void;
}

export async function harness(secrets: SecretStore = new MemorySecretStore()): Promise<Harness> {
  const root = await tempDir('h');
  const workspace = path.join(root, '작업 폴더');
  const appData = path.join(root, 'appdata');
  await fs.mkdir(workspace, { recursive: true });
  await fs.mkdir(appData, { recursive: true });
  const fakeLog = path.join(root, 'calls.jsonl');
  const extraEnv: Record<string, string> = { FAKE_LOG: fakeLog, FAKE_MODE: '' };
  const redactor = new Redactor();
  const store = new ProjectStore(path.join(appData, 'projects'), redactor);
  const guard = new WorkspaceGuard(workspace, path.join(appData, 'backups'));
  const callProvider = createProviderCaller({
    resolveCli: (name: CliName) => ({ command: process.execPath, prefixArgs: [FAKE_CLI, name] }),
    secrets,
    redactor,
    scratchDir: path.join(appData, 'scratch'),
    extraEnv,
  });
  const deps: SessionDeps = {
    store,
    guard,
    callProvider,
    runTool: (toolFile, rows, options) => runTool({ toolFile, rows, options }),
    today: () => TODAY,
  };
  return {
    root,
    workspace,
    appData,
    fakeLog,
    store,
    deps,
    setMode: (mode) => {
      extraEnv.FAKE_MODE = mode;
    },
    async calls() {
      const text = await fs.readFile(fakeLog, 'utf8').catch(() => '');
      return text
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l));
    },
    newSession: (provider = { provider: 'claude', auth: 'account' }) =>
      Session.create(
        { name: '지연 주문 찾기', workspaceDir: workspace, request: '주문 파일에서 배송이 늦은 주문을 찾아줘', inputFile: SAMPLE, provider },
        deps,
      ),
  };
}

export async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (!(await check())) {
    if (Date.now() - start > timeoutMs) throw new Error('기다리는 조건이 시간 안에 오지 않았습니다');
    await new Promise((r) => setTimeout(r, 50));
  }
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
