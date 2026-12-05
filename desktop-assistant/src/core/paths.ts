import fs from 'node:fs/promises';
import path from 'node:path';

export class OutsideWorkspaceError extends Error {
  constructor(target: string) {
    super(`작업 폴더 밖이라 바꿀 수 없습니다: ${target}`);
    this.name = 'OutsideWorkspaceError';
  }
}

/** target 이 root 와 같거나 그 아래인지. Windows 는 대소문자를 구분하지 않는다. */
export function isInside(root: string, target: string, p: path.PlatformPath = path): boolean {
  const fold = (s: string) => (p === path.win32 ? s.toLowerCase() : s);
  const r = fold(p.resolve(root));
  const t = fold(p.resolve(r, target));
  const rel = p.relative(r, t);
  return rel === '' || (!rel.startsWith('..') && !p.isAbsolute(rel));
}

/** 아직 없는 경로도 가장 가까운 기존 조상의 실제 경로로 풀어 심볼릭 링크 탈출을 막는다. */
async function realpathLoose(target: string): Promise<string> {
  const rest: string[] = [];
  let cur = target;
  for (;;) {
    try {
      return path.join(await fs.realpath(cur), ...rest.reverse());
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      const parent = path.dirname(cur);
      if (parent === cur) return target;
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

/** 작업 폴더 기준 상대 경로를 실제 절대 경로로 바꾼다. 밖이면 OutsideWorkspaceError. */
export async function resolveInWorkspace(root: string, rel: string): Promise<string> {
  const realRoot = await fs.realpath(root);
  const lexical = path.resolve(realRoot, rel);
  if (!isInside(realRoot, lexical)) throw new OutsideWorkspaceError(rel);
  const real = await realpathLoose(lexical);
  if (!isInside(realRoot, real)) throw new OutsideWorkspaceError(rel);
  return real;
}
