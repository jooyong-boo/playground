import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { KeyringSecretStore, Redactor } from '../src/core/secrets.js';
import { buildInvocation } from '../src/core/providers.js';
import { harness, MemorySecretStore } from './helpers.js';

const FAKE_KEY = 'sk-test-' + 'Zq9'.repeat(12);

async function readAll(dir: string): Promise<string> {
  let out = '';
  for (const entry of await fs.readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) out += await fs.readFile(path.join(entry.parentPath, entry.name), 'utf8');
  }
  return out;
}

describe('API 키 보관', () => {
  it('[task:desktop-assistant:T-06] API 키를 운영체제 보안 저장소에 넣고 꺼내고 지운다', async () => {
    const service = `desktop-assistant-test-${process.pid}-${Date.now()}`;
    const store = new KeyringSecretStore(service);
    try {
      expect(await store.get('apiKey:claude')).toBeNull();
      await store.set('apiKey:claude', FAKE_KEY);
      // 새 객체로 읽어도 같은 값: 메모리가 아니라 운영체제 저장소에 있다
      expect(await new KeyringSecretStore(service).get('apiKey:claude')).toBe(FAKE_KEY);
    } finally {
      await store.delete('apiKey:claude');
    }
    expect(await store.get('apiKey:claude')).toBeNull();
  });

  it('[task:desktop-assistant:T-06] API 키는 실행 환경변수로만 넘기고 작업 기록·프로젝트 파일·내보내기에 남지 않는다', async () => {
    const secrets = new MemorySecretStore();
    await secrets.set('apiKey:claude', FAKE_KEY);
    const h = await harness(secrets);
    const s = await h.newSession({ provider: 'claude', auth: 'apiKey' });
    await s.start();
    expect(s.project.status).toBe('done');

    const calls = await h.calls();
    expect(calls.every((c) => c.keyVarsPresent.join() === 'ANTHROPIC_API_KEY')).toBe(true);
    expect(calls.every((c) => !c.args.join(' ').includes(FAKE_KEY))).toBe(true);

    // 실패 메시지에 키가 섞여 들어와도 기록에서는 가린다
    s.addLog(`요청 실패: invalid x-api-key ${FAKE_KEY}`);
    await h.store.save(s.project);
    const exportFile = path.join(h.root, 'export.json');
    await h.store.exportTo(s.project.id, exportFile);

    expect(await readAll(h.appData)).not.toContain(FAKE_KEY);
    expect(await readAll(h.workspace)).not.toContain(FAKE_KEY);
    expect(await fs.readFile(exportFile, 'utf8')).not.toContain(FAKE_KEY);
  });

  it('[task:desktop-assistant:T-06] 계정 로그인 모드에서는 상속된 API 키 환경변수를 지워 연결 방식이 바뀌지 않는다', () => {
    const base = { PATH: '/usr/bin', HOME: '/home/u', ANTHROPIC_API_KEY: 'x', OPENAI_API_KEY: 'y', CODEX_API_KEY: 'z', GEMINI_API_KEY: 'w', GOOGLE_API_KEY: 'v', SECRET_TOKEN: 's' };
    for (const provider of ['codex', 'claude', 'gemini'] as const) {
      const inv = buildInvocation({
        choice: { provider, auth: 'account' },
        prompt: 'p',
        schema: {},
        schemaFile: '/tmp/s.json',
        outputFile: '/tmp/o.txt',
        cwd: '/tmp',
        cli: { command: provider, prefixArgs: [] },
        baseEnv: base,
      });
      expect(Object.keys(inv.env).filter((k) => /KEY|TOKEN/.test(k))).toEqual([]);
      expect(inv.env.PATH).toBe('/usr/bin');
    }
    const keyed = buildInvocation({
      choice: { provider: 'codex', auth: 'apiKey' },
      prompt: 'p',
      schema: {},
      schemaFile: '/tmp/s.json',
      outputFile: '/tmp/o.txt',
      cwd: '/tmp',
      cli: { command: 'codex', prefixArgs: [] },
      apiKey: FAKE_KEY,
      baseEnv: base,
    });
    expect(Object.keys(keyed.env).filter((k) => /KEY|TOKEN/.test(k))).toEqual(['CODEX_API_KEY']);
  });

  it('[task:desktop-assistant:T-06] 기록용 문자열에서 알려진 키를 가린다', () => {
    const r = new Redactor();
    r.add(FAKE_KEY);
    expect(r.redact(`실패: ${FAKE_KEY} 끝`)).toBe('실패: [가림] 끝');
  });
});
