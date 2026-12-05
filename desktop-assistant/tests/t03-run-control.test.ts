import { describe, expect, it } from 'vitest';
import { harness, isAlive, waitFor } from './helpers.js';

describe('실행 중 설명·중지·조건 변경', () => {
  it('[task:desktop-assistant:T-03] 실행 중 질문하면 현재 작업 기록에 근거한 설명을 받는다', async () => {
    const h = await harness();
    h.setMode('slow-build');
    const s = await h.newSession();
    const run = s.start();
    await waitFor(async () => (await h.calls()).some((c) => c.step === 'build'));

    const answer = await s.ask('지금 뭐 하고 있어?');

    const explainCall = (await h.calls()).find((c) => c.step === 'explain');
    expect(explainCall).toBeDefined();
    // 설명 요청에는 지금까지의 작업 기록·결정·질문이 들어간다
    const lastLog = s.project.log.at(-1)!;
    expect(explainCall!.prompt).toContain(lastLog.text);
    expect(explainCall!.prompt).toContain('주문 파일에서 배송이 늦은 주문을 찾아줘');
    expect(explainCall!.prompt).toContain('지금 뭐 하고 있어?');
    expect(explainCall!.prompt).toContain('예정일보다 배송일이 늦거나');
    expect(answer).toContain('기록');
    const chat = s.project.chat.at(-1)!;
    expect(chat.role).toBe('assistant');
    expect(chat.basis?.length).toBeGreaterThan(0);
    s.stop();
    await run;
  });

  it('[task:desktop-assistant:T-03] 중지하면 실행 중인 제공자 프로세스가 끝나고 완료한 단계는 남는다', async () => {
    const h = await harness();
    h.setMode('slow-build');
    const s = await h.newSession();
    const run = s.start();
    await waitFor(async () => (await h.calls()).some((c) => c.step === 'build'));
    const buildPid = (await h.calls()).find((c) => c.step === 'build')!.pid;
    expect(isAlive(buildPid)).toBe(true);

    s.stop();
    await run;

    await waitFor(() => !isAlive(buildPid), 5_000);
    expect(s.project.status).toBe('stopped');
    expect(s.project.steps.find((x) => x.id === 'plan')!.status).toBe('done');
    expect(s.project.steps.find((x) => x.id === 'build')!.status).toBe('pending');
    const saved = await h.store.load(s.project.id);
    expect(saved.status).toBe('stopped');
  });

  it('[task:desktop-assistant:T-03] 실행 중 조건을 바꾸면 후속 실행과 미리보기에 반영된다', async () => {
    const h = await harness();
    h.setMode('slow-build');
    const s = await h.newSession();
    const run = s.start();
    await waitFor(async () => (await h.calls()).some((c) => c.step === 'build'));

    h.setMode('');
    await s.changeConditions('취소된 주문은 빼줘');
    await run;
    await s.whenIdle();

    expect(s.project.status).toBe('done');
    expect(s.project.conditions).toContain('취소된 주문은 빼줘');
    const builds = (await h.calls()).filter((c) => c.step === 'build');
    expect(builds.at(-1)!.prompt).toContain('취소된 주문은 빼줘');
    const preview = s.project.runs.at(-1)!;
    const cancelled = preview.rows.find((r) => r.row['주문번호'] === 'A-1004')!;
    expect(cancelled.label).toBe('제외');
    expect(cancelled.reason).toContain('취소');
    expect(preview.counts['지연']).toBe(3);
  });
});
