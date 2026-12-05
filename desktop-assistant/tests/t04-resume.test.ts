import { describe, expect, it } from 'vitest';
import { harness } from './helpers.js';
import { classifyFailure } from '../src/core/providers.js';

describe('한도·연결 끊김 뒤 이어서 실행', () => {
  it('[task:desktop-assistant:T-04] 사용량 한도에 걸리면 완료 단계를 보존하고 사용자가 고른 제공자로 남은 단계부터 이어 간다', async () => {
    const h = await harness();
    h.setMode('limit-build');
    const s = await h.newSession({ provider: 'codex', auth: 'account' });
    await s.start();

    expect(s.project.status).toBe('needs_provider_choice');
    expect(s.project.failure?.kind).toBe('limit');
    const plan = s.project.steps.find((x) => x.id === 'plan')!;
    expect(plan.status).toBe('done');
    // 앱을 다시 열어도 같은 지점에 있다
    const saved = await h.store.load(s.project.id);
    expect(saved.status).toBe('needs_provider_choice');
    expect(saved.steps.find((x) => x.id === 'plan')!.output).toEqual(plan.output);

    h.setMode('');
    await s.resume({ provider: 'gemini', auth: 'account' });

    expect(s.project.status).toBe('done');
    const calls = await h.calls();
    expect(calls.map((c) => `${c.bin}:${c.step}`)).toEqual(['codex:plan', 'codex:build', 'agy:build']);
    // 이어 가는 제공자는 앞 단계 결과를 받는다
    expect(calls.at(-1)!.prompt).toContain('예정일보다 배송일이 늦거나');
    expect(s.project.provider).toEqual({ provider: 'gemini', auth: 'account' });
    expect(s.project.steps.find((x) => x.id === 'build')!.provider).toEqual({ provider: 'gemini', auth: 'account' });
    expect(s.project.runs).toHaveLength(1);
  });

  it('[task:desktop-assistant:T-04] 연결이 끊기면 같은 방식으로 멈추고 다른 제공자로 이어 간다', async () => {
    const h = await harness();
    h.setMode('disconnect-build');
    const s = await h.newSession({ provider: 'claude', auth: 'account' });
    await s.start();
    expect(s.project.status).toBe('needs_provider_choice');
    expect(s.project.failure?.kind).toBe('disconnected');

    h.setMode('');
    await s.resume({ provider: 'codex', auth: 'account' });
    expect(s.project.status).toBe('done');
    expect((await h.calls()).filter((c) => c.step === 'plan')).toHaveLength(1);
  });

  it('[task:desktop-assistant:T-04] 세 제공자의 한도·끊김 문구를 구분한다', () => {
    // 문구 출처: codex 0.174 바이너리 문자열, claude 2.1.337 바이너리의 오류 안내 목록, Gemini API 429 RESOURCE_EXHAUSTED
    expect(classifyFailure("You've hit your usage limit. Upgrade to Pro")).toBe('limit');
    expect(classifyFailure('Claude AI usage limit reached|1767225600')).toBe('limit');
    expect(classifyFailure('API Error: 429 rate limited')).toBe('limit');
    expect(classifyFailure('RESOURCE_EXHAUSTED: quota')).toBe('limit');
    expect(classifyFailure('Your credit balance is too low')).toBe('limit');
    expect(classifyFailure('stream disconnected before completion')).toBe('disconnected');
    expect(classifyFailure('getaddrinfo ENOTFOUND api.anthropic.com')).toBe('disconnected');
    expect(classifyFailure('API Error: Connection error. (ECONNRESET)')).toBe('disconnected');
    expect(classifyFailure('Invalid API key · Please run /login')).toBe('auth');
    expect(classifyFailure('something odd')).toBe('other');
  });
});
