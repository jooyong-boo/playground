import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Session } from '../src/core/engine.js';
import { ProjectStore } from '../src/core/store.js';
import { harness, SAMPLE2 } from './helpers.js';

describe('다시 열기와 재실행', () => {
  it('[task:desktop-assistant:T-05] 앱을 다시 열면 프로젝트·결정·결과가 복원되고 새 입력 파일로 도구를 다시 실행한다', async () => {
    const h = await harness();
    const first = await h.newSession();
    await first.changeConditions('취소된 주문은 빼줘');
    await first.whenIdle();
    expect(first.project.status).toBe('done');
    const callsBefore = (await h.calls()).length;

    // 앱 재시작: 새 저장소 객체로 디스크에서 다시 읽는다
    const store = new ProjectStore(h.store.dir);
    const listed = await store.list();
    expect(listed.map((p) => p.id)).toContain(first.project.id);
    const restored = new Session(await store.load(first.project.id), { ...h.deps, store });

    expect(restored.project.request).toBe('주문 파일에서 배송이 늦은 주문을 찾아줘');
    expect(restored.project.conditions).toEqual(['취소된 주문은 빼줘']);
    expect(restored.project.decisions.map((d) => d.kind)).toEqual(expect.arrayContaining(['request', 'condition', 'plan']));
    expect(restored.project.steps.every((x) => x.status === 'done')).toBe(true);
    expect(restored.project.runs.at(-1)!.counts['지연']).toBe(3);
    expect(restored.project.toolFile).toBeDefined();

    const run = await restored.rerun(SAMPLE2);

    expect((await h.calls()).length).toBe(callsBefore); // AI 를 다시 부르지 않는다
    expect(run.inputFile).toBe(SAMPLE2);
    expect(run.rows.map((r) => [r.row['주문번호'], r.label])).toEqual([
      ['B-2001', '지연'],
      ['B-2002', '제외'],
      ['B-2003', '정상'],
    ]);
    // 결과 파일이 작업 폴더 안에 생기고 이유 열이 들어 있다
    expect(run.outputFile.startsWith(h.workspace)).toBe(true);
    const csv = await fs.readFile(run.outputFile, 'utf8');
    expect(csv).toContain('이유');
    expect(csv).toContain('취소 주문이라 제외했습니다');
    const again = await new ProjectStore(h.store.dir).load(first.project.id);
    expect(again.runs.at(-1)!.inputFile).toBe(SAMPLE2);
    expect(path.dirname(run.outputFile)).toBe(path.join(h.workspace, '결과'));
  });

  it('[task:desktop-assistant:T-05] 저장이 한 번 실패해도 이후 진행은 계속 저장돼 다시 열 때 복원된다', async () => {
    const h = await harness();
    const s = await h.newSession();
    const realSave = h.store.save.bind(h.store);
    let failed = false;
    h.store.save = async (p) => {
      if (!failed && p.steps.find((x) => x.id === 'plan')?.status === 'done') {
        failed = true; // 백신·색인기가 파일을 잡은 것처럼 한 번 실패한다
        throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
      }
      return realSave(p);
    };
    await s.start().catch(() => undefined);
    await s.whenIdle();
    expect(failed).toBe(true);
    expect(s.project.status).toBe('done');
    const again = await new ProjectStore(h.store.dir).load(s.project.id);
    expect(again.status).toBe('done');
    expect(again.runs.length).toBe(1);
  });
});
