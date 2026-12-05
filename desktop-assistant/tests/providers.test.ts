import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { cliFor, parseOutput } from '../src/core/providers.js';

const real = (f: string) => fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'real', f), 'utf8');
const want = { ok: true, word: '안녕' };

describe('제공자 출력 해석 (실측 출력)', () => {
  it('codex exec --json 의 마지막 agent_message 를 읽는다', () => {
    expect(parseOutput('codex', 0, real('codex-exec.jsonl'), '')).toEqual({ ok: true, data: want });
  });
  it('codex 는 -o 마지막 메시지 파일을 우선한다', () => {
    expect(parseOutput('codex', 0, '', '', JSON.stringify(want))).toEqual({ ok: true, data: want });
  });
  it('claude -p json 의 structured_output 을 읽는다', () => {
    expect(parseOutput('claude', 0, real('claude-print.json'), '')).toEqual({ ok: true, data: want });
  });
  it('agy -p json 의 structured_output 을 읽는다', () => {
    expect(parseOutput('agy', 0, real('agy-print.json'), '')).toEqual({ ok: true, data: want });
  });
  it('gemini -o json 의 response 안 코드 블록 JSON 을 읽는다', () => {
    const out = JSON.stringify({ response: '설명\n```json\n{"ok":true,"word":"안녕"}\n```', stats: {} });
    expect(parseOutput('gemini', 0, out, '')).toEqual({ ok: true, data: want });
  });
  it('실패 출력은 종류를 붙여 돌려준다', () => {
    const out = JSON.stringify({ error: { type: 'Error', message: 'You exceeded your current quota (429)', code: 1 } });
    expect(parseOutput('gemini', 1, out, '')).toMatchObject({ ok: false, failure: { kind: 'limit' } });
    expect(parseOutput('agy', 1, '', 'This client is no longer supported for Gemini Code Assist for individuals')).toMatchObject({ ok: false, failure: { kind: 'auth' } });
    expect(parseOutput('claude', 0, JSON.stringify({ type: 'result', is_error: false, result: '그냥 글' }), '')).toMatchObject({ ok: false, failure: { kind: 'invalid_output' } });
  });
  it('Gemini 는 계정이면 Antigravity CLI, API 키면 Gemini CLI 를 쓴다', () => {
    expect(cliFor({ provider: 'gemini', auth: 'account' })).toBe('agy');
    expect(cliFor({ provider: 'gemini', auth: 'apiKey' })).toBe('gemini');
    expect(cliFor({ provider: 'codex', auth: 'apiKey' })).toBe('codex');
  });
});
