import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Redactor } from './secrets.js';
import { PROJECT_SCHEMA_VERSION, type Project } from './types.js';

const SAFE_ID = /^[\w-]+$/;
// Windows 에서 백신·색인기가 막 쓴 파일을 잠깐 잡으면 rename 이 EPERM·EBUSY 로 실패한다. 잠시 뒤 다시 한다.
// ponytail: 짧은 잠금만 다룬다(최대 약 1.8초). 계속 잠겨 있으면 오류를 그대로 올린다.
const RENAME_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RENAME_TRIES = 8;

async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      return await fs.rename(from, to);
    } catch (e) {
      if (i >= RENAME_TRIES || !RENAME_RETRY_CODES.has((e as NodeJS.ErrnoException).code ?? '')) {
        await fs.rm(from, { force: true });
        throw e;
      }
      await new Promise((r) => setTimeout(r, 50 * i));
    }
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 저장된 프로젝트를 현재 판으로 읽는다. 앱 업데이트 뒤에도 예전 파일을 열 수 있게 여기서 판을 올린다. */
export function migrateProject(raw: unknown): Project {
  if (!isObject(raw) || typeof raw.id !== 'string' || !SAFE_ID.test(raw.id)) throw new Error('프로젝트 파일 형식이 올바르지 않습니다');
  const version = typeof raw.schemaVersion === 'number' ? raw.schemaVersion : 1;
  if (version > PROJECT_SCHEMA_VERSION) throw new Error('이 프로젝트는 더 새 버전의 앱에서 저장됐습니다. 앱을 업데이트해 주세요.');
  const arr = (k: string) => (Array.isArray(raw[k]) ? (raw[k] as unknown[]) : []);
  return {
    ...(raw as unknown as Project),
    schemaVersion: PROJECT_SCHEMA_VERSION,
    conditions: arr('conditions') as string[],
    decisions: arr('decisions') as Project['decisions'],
    steps: arr('steps') as Project['steps'],
    runs: arr('runs') as Project['runs'],
    log: arr('log') as Project['log'],
    chat: arr('chat') as Project['chat'],
  };
}

export class ProjectStore {
  constructor(
    readonly dir: string,
    readonly redactor?: Redactor,
  ) {}

  private file(id: string): string {
    if (!SAFE_ID.test(id)) throw new Error(`프로젝트 이름이 올바르지 않습니다: ${id}`);
    return path.join(this.dir, `${id}.json`);
  }

  private serialize(value: unknown): string {
    const text = JSON.stringify(value, null, 2);
    return this.redactor ? this.redactor.redact(text) : text;
  }

  /** 임시 파일에 쓴 뒤 바꿔 끼워, 쓰는 도중 앱이 꺼져도 프로젝트가 깨지지 않게 한다. */
  async save(p: Project): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    const target = this.file(p.id);
    const tmp = `${target}.${randomUUID()}.tmp`;
    await fs.writeFile(tmp, this.serialize(p));
    await renameWithRetry(tmp, target);
  }

  async load(id: string): Promise<Project> {
    return migrateProject(JSON.parse(await fs.readFile(this.file(id), 'utf8')));
  }

  /** 읽을 수 있는 프로젝트를 최근 순으로. 깨진 파일은 목록에서 뺀다(파일은 지우지 않는다). */
  async list(): Promise<Project[]> {
    const names = await fs.readdir(this.dir).catch(() => [] as string[]);
    const loaded = await Promise.all(
      names
        .filter((n) => n.endsWith('.json'))
        .map((n) => this.load(n.slice(0, -'.json'.length)).catch(() => null)),
    );
    return loaded.filter((p): p is Project => p !== null).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /** 다른 컴퓨터로 옮기거나 보관할 묶음. 비밀값은 프로젝트에 없고, 섞여 든 문자열도 가린다. */
  async exportTo(id: string, file: string): Promise<void> {
    const project = await this.load(id);
    const toolCode = project.toolFile ? await fs.readFile(project.toolFile, 'utf8').catch(() => null) : null;
    await fs.writeFile(file, this.serialize({ format: 'desktop-assistant-project', exportedAt: new Date().toISOString(), project, toolCode }));
  }
}
