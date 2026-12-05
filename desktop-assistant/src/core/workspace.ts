import fs from 'node:fs/promises';
import path from 'node:path';
import { isInside, OutsideWorkspaceError, resolveInWorkspace } from './paths.js';

export interface ChangeSet {
  id: string;
  label: string;
  at: string;
  files: { rel: string; existed: boolean }[];
  tree: boolean;
}

const SAFE_ID = /^[\w.-]+$/;

/**
 * 작업 폴더 안에서만 파일을 쓰고, 쓰기 전 상태를 작업 폴더 밖(앱 데이터)에 남겨 되돌릴 수 있게 한다.
 * 변경 묶음(change set) 하나 = 사용자가 한 번에 되돌리는 단위.
 */
export class WorkspaceGuard {
  constructor(
    readonly root: string,
    readonly backupRoot: string,
  ) {
    if (isInside(root, backupRoot)) throw new OutsideWorkspaceError(backupRoot);
  }

  private dir(id: string): string {
    if (!SAFE_ID.test(id)) throw new Error(`변경 묶음 이름이 올바르지 않습니다: ${id}`);
    return path.join(this.backupRoot, id);
  }

  private async readMeta(id: string): Promise<ChangeSet | null> {
    try {
      return JSON.parse(await fs.readFile(path.join(this.dir(id), 'meta.json'), 'utf8')) as ChangeSet;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }

  private async writeMeta(meta: ChangeSet): Promise<void> {
    await fs.mkdir(this.dir(meta.id), { recursive: true });
    await fs.writeFile(path.join(this.dir(meta.id), 'meta.json'), JSON.stringify(meta, null, 2));
  }

  /** 파일을 쓰고 절대 경로를 돌려준다. 이 묶음에서 처음 건드리는 파일이면 원래 상태를 백업한다. */
  async writeFile(rel: string, data: string | Uint8Array, changeSetId: string, label = ''): Promise<string> {
    const abs = await resolveInWorkspace(this.root, rel);
    const realRoot = await fs.realpath(this.root);
    const relNorm = path.relative(realRoot, abs).split(path.sep).join('/');
    const meta = (await this.readMeta(changeSetId)) ?? { id: changeSetId, label, at: new Date().toISOString(), files: [], tree: false };
    if (!meta.tree && !meta.files.some((f) => f.rel === relNorm)) {
      const existed = await fs.stat(abs).then((s) => s.isFile(), () => false);
      if (existed) {
        const backup = path.join(this.dir(changeSetId), 'files', relNorm);
        await fs.mkdir(path.dirname(backup), { recursive: true });
        await fs.copyFile(abs, backup);
      }
      await this.writeMeta({ ...meta, files: [...meta.files, { rel: relNorm, existed }] });
    }
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, data);
    return abs;
  }

  /** 명령 실행처럼 무엇이 바뀔지 모를 때 작업 폴더 전체를 백업한다. */
  // ponytail: 폴더 전체 복사라 큰 작업 폴더에서는 느리다. 커지면 변경 감시 기반 백업으로 바꾼다.
  async snapshotTree(changeSetId: string, label: string): Promise<void> {
    const dest = path.join(this.dir(changeSetId), 'tree');
    await fs.rm(dest, { recursive: true, force: true });
    await fs.cp(this.root, dest, { recursive: true, verbatimSymlinks: true });
    await this.writeMeta({ id: changeSetId, label, at: new Date().toISOString(), files: [], tree: true });
  }

  async listChangeSets(): Promise<ChangeSet[]> {
    const ids = await fs.readdir(this.backupRoot).catch(() => [] as string[]);
    const metas = await Promise.all(ids.filter((id) => SAFE_ID.test(id)).map((id) => this.readMeta(id)));
    return metas.filter((m): m is ChangeSet => m !== null).sort((a, b) => b.at.localeCompare(a.at));
  }

  /** 묶음 이전 상태로 되돌리고, 되돌린 상대 경로 목록을 돌려준다. */
  async restore(changeSetId: string): Promise<string[]> {
    const meta = await this.readMeta(changeSetId);
    if (!meta) throw new Error(`되돌릴 변경을 찾지 못했습니다: ${changeSetId}`);
    if (meta.tree) return this.restoreTree(changeSetId);
    for (const f of meta.files) {
      const abs = await resolveInWorkspace(this.root, f.rel);
      if (f.existed) {
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.copyFile(path.join(this.dir(changeSetId), 'files', f.rel), abs);
      } else {
        await fs.rm(abs, { force: true });
      }
    }
    return meta.files.map((f) => f.rel);
  }

  private async restoreTree(changeSetId: string): Promise<string[]> {
    const src = path.join(this.dir(changeSetId), 'tree');
    const entries = await fs.readdir(this.root);
    await Promise.all(entries.map((e) => fs.rm(path.join(this.root, e), { recursive: true, force: true })));
    await fs.cp(src, this.root, { recursive: true, verbatimSymlinks: true });
    return fs.readdir(this.root);
  }
}
