import { describe, expect, it } from 'vitest';
import { migrateProject } from '../src/core/store.js';
import { PROJECT_SCHEMA_VERSION } from '../src/core/types.js';

describe('프로젝트 파일 판 올림', () => {
  it('현재 판은 그대로 읽는다', () => {
    const p = migrateProject({ schemaVersion: PROJECT_SCHEMA_VERSION, id: 'x', steps: [], runs: [], log: [], chat: [], conditions: [], decisions: [] });
    expect(p.id).toBe('x');
  });
  it('더 새 판의 파일은 열지 않고 업데이트를 안내한다', () => {
    expect(() => migrateProject({ schemaVersion: PROJECT_SCHEMA_VERSION + 1, id: 'x' })).toThrow(/새 버전/);
  });
  it('형식이 깨진 파일은 거부한다', () => {
    expect(() => migrateProject({ id: 3 })).toThrow();
  });
});
