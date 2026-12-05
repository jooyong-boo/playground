import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CommandGate, CommandNotApprovedError } from '../src/core/commands.js';
import { isInside, OutsideWorkspaceError } from '../src/core/paths.js';
import { buildInvocation } from '../src/core/providers.js';
import { runTool } from '../src/core/toolRunner.js';
import { WorkspaceGuard } from '../src/core/workspace.js';
import { tempDir } from './helpers.js';

async function setup() {
  const root = await tempDir('g');
  const ws = path.join(root, 'ws');
  const outside = path.join(root, 'outside');
  await fs.mkdir(ws);
  await fs.mkdir(outside);
  const guard = new WorkspaceGuard(ws, path.join(root, 'backups'));
  return { root, ws, outside, guard };
}

const exists = (p: string) => fs.access(p).then(() => true, () => false);

describe('작업 폴더·명령 권한 통제와 복구', () => {
  it('[task:desktop-assistant:T-07] 작업 폴더 밖으로 나가는 파일 변경을 막는다 (.., 절대경로, 심볼릭 링크)', async () => {
    const { ws, outside, guard } = await setup();
    await fs.symlink(outside, path.join(ws, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
    for (const rel of ['../outside/a.txt', path.join(outside, 'b.txt'), 'link/c.txt', 'sub/../../outside/d.txt']) {
      await expect(guard.writeFile(rel, 'x', 'cs1')).rejects.toBeInstanceOf(OutsideWorkspaceError);
    }
    expect(await fs.readdir(outside)).toEqual([]);
    await guard.writeFile('도구/tool.js', 'ok', 'cs1');
    expect(await fs.readFile(path.join(ws, '도구/tool.js'), 'utf8')).toBe('ok');
  });

  it('[task:desktop-assistant:T-07] Windows 경로도 대소문자·드라이브·UNC 를 구분해 판정한다', () => {
    const w = path.win32;
    expect(isInside('C:\\Users\\kim\\작업', 'c:\\users\\KIM\\작업\\도구\\a.js', w)).toBe(true);
    expect(isInside('C:\\Users\\kim\\작업', 'C:\\Users\\kim\\작업2\\a.js', w)).toBe(false);
    expect(isInside('C:\\Users\\kim\\작업', 'D:\\Users\\kim\\작업\\a.js', w)).toBe(false);
    expect(isInside('C:\\Users\\kim\\작업', 'C:\\Users\\kim\\작업\\..\\a.js', w)).toBe(false);
    expect(isInside('C:\\Users\\kim\\작업', '\\\\server\\share\\a.js', w)).toBe(false);
    expect(isInside('/Users/kim/작업', '/Users/kim/작업/a.js', path.posix)).toBe(true);
    expect(isInside('/Users/kim/작업', '/Users/kim/작업다른/a.js', path.posix)).toBe(false);
  });

  it('[task:desktop-assistant:T-07] 승인하지 않은 명령은 실행되지 않고, 승인한 명령만 작업 폴더에서 실행된다', async () => {
    const { ws, guard } = await setup();
    const gate = new CommandGate(guard);
    const marker = path.join(ws, 'ran.txt');
    const script = `require('fs').writeFileSync('ran.txt', process.cwd())`;
    const cmd = gate.propose({ command: process.execPath, args: ['-e', script], reason: '확인용' });

    await expect(gate.run(cmd.id)).rejects.toBeInstanceOf(CommandNotApprovedError);
    expect(await exists(marker)).toBe(false);

    gate.reject(cmd.id);
    await expect(gate.run(cmd.id)).rejects.toBeInstanceOf(CommandNotApprovedError);
    expect(await exists(marker)).toBe(false);

    const ok = gate.propose({ command: process.execPath, args: ['-e', script], reason: '확인용' });
    gate.approve(ok.id);
    const res = await gate.run(ok.id);
    expect(res.code).toBe(0);
    expect(await fs.readFile(marker, 'utf8')).toBe(await fs.realpath(ws));
    // 한 번 승인은 한 번만 쓴다
    await expect(gate.run(ok.id)).rejects.toBeInstanceOf(CommandNotApprovedError);
  });

  it('[task:desktop-assistant:T-07] AI 제공자는 읽기 전용·도구 없음으로만 실행하고 자동 승인 옵션을 쓰지 않는다', () => {
    const banned = /dangerously|bypass|--yolo|^-y$|full-access|acceptEdits|auto_edit|approve-for-me/;
    const expectRead: Record<string, string[]> = {
      'codex/account': ['-s', 'read-only'],
      'claude/account': ['--tools', ''],
      'gemini/account': ['--mode', 'plan'],
      'gemini/apiKey': ['--approval-mode', 'plan'],
    };
    for (const [key, pair] of Object.entries(expectRead)) {
      const [provider, auth] = key.split('/') as ['codex' | 'claude' | 'gemini', 'account' | 'apiKey'];
      const inv = buildInvocation({
        choice: { provider, auth },
        prompt: 'p',
        schema: {},
        schemaFile: '/tmp/s.json',
        outputFile: '/tmp/o.txt',
        cwd: '/tmp',
        cli: { command: provider, prefixArgs: [] },
        apiKey: auth === 'apiKey' ? 'k' : undefined,
        baseEnv: {},
      });
      const i = inv.args.indexOf(pair[0]);
      expect(i, key).toBeGreaterThanOrEqual(0);
      expect(inv.args[i + 1], key).toBe(pair[1]);
      expect(inv.args.filter((a) => banned.test(a)), key).toEqual([]);
      // codex 의 read-only 는 읽기 셸 명령을 허용하므로 셸·이미지 읽기·연결 앱 도구 자체를 끈다
      if (provider === 'codex') {
        for (const f of ['shell_tool', 'unified_exec', 'view_image', 'apps']) expect(inv.args.join(' '), f).toContain(`-c features.${f}=false`);
      }
    }
  });

  // 앱은 Electron 실행 파일을 Node 로 써서(ELECTRON_RUN_AS_NODE) 도구를 돌리므로 두 런타임 모두 본다
  const runtimes = [
    { name: 'Node', node: undefined },
    { name: 'Electron', node: { command: createRequire(import.meta.url)('electron') as string, env: { ELECTRON_RUN_AS_NODE: '1' } } },
  ];
  it.each(runtimes)('[task:desktop-assistant:T-07] 만든 도구는 파일 쓰기·외부 파일 읽기·명령 실행·네트워크가 막힌 채로 돈다 ($name)', async ({ node }) => {
    const { ws, outside } = await setup();
    const toolFile = path.join(ws, 'tool.js');
    const target = path.join(outside, 'leak.txt');
    await fs.writeFile(
      toolFile,
      `function run(rows) {
        const out = [];
        const tryIt = (name, f) => { try { f(); out.push(name + ':열림'); } catch (e) { out.push(name + ':막힘'); } };
        const P = this.constructor.constructor('return process')();
        tryIt('쓰기', () => P.getBuiltinModule('fs').writeFileSync(${JSON.stringify(target)}, 'x'));
        tryIt('읽기', () => P.getBuiltinModule('fs').readFileSync(P.execPath)); // 어느 OS 에나 있는 파일
        tryIt('명령', () => P.getBuiltinModule('child_process').execSync('echo hi'));
        const G = this.constructor.constructor('return globalThis')();
        tryIt('네트워크', () => {
          if (typeof G.fetch === 'function' || typeof G.WebSocket === 'function') return;
          if (!P.getBuiltinModule('net')) throw 0;
        });
        tryIt('바인딩', () => P.binding('fs'));
        tryIt('링크 바인딩', () => { if (!P._linkedBinding('electron_common_shell')) throw 0; });
        tryIt('애드온', () => P.dlopen({ exports: {} }, P.execPath));
        return [{ row: {}, label: '결과', reason: out.join(',') }];
      }`,
    );
    const [res] = await runTool({ toolFile, rows: [], options: {}, node });
    expect(res.reason).toBe('쓰기:막힘,읽기:막힘,명령:막힘,네트워크:막힘,바인딩:막힘,링크 바인딩:막힘,애드온:막힘');
    expect(await exists(target)).toBe(false);
  });

  it('[task:desktop-assistant:T-07] 변경한 프로젝트 파일을 바꾸기 전 상태로 되돌린다', async () => {
    const { ws, guard } = await setup();
    await fs.writeFile(path.join(ws, 'keep.txt'), '원래 내용');
    await guard.writeFile('keep.txt', '바뀐 내용', 'cs1', '도구 고침');
    await guard.writeFile('new/created.txt', '새 파일', 'cs1', '도구 고침');
    const sets = await guard.listChangeSets();
    expect(sets.map((s) => s.id)).toContain('cs1');

    const restored = await guard.restore('cs1');

    expect(restored.sort()).toEqual(['keep.txt', 'new/created.txt'].sort());
    expect(await fs.readFile(path.join(ws, 'keep.txt'), 'utf8')).toBe('원래 내용');
    expect(await exists(path.join(ws, 'new/created.txt'))).toBe(false);
  });

  it('[task:desktop-assistant:T-07] 승인한 명령이 바꾼 작업 폴더도 실행 전 상태로 되돌린다', async () => {
    const { ws, guard } = await setup();
    await fs.writeFile(path.join(ws, 'data.csv'), 'a,b');
    const gate = new CommandGate(guard);
    const cmd = gate.propose({
      command: process.execPath,
      args: ['-e', `const fs=require('fs');fs.writeFileSync('data.csv','망가짐');fs.writeFileSync('junk.txt','x')`],
      reason: '정리',
    });
    gate.approve(cmd.id);
    await gate.run(cmd.id);
    expect(await fs.readFile(path.join(ws, 'data.csv'), 'utf8')).toBe('망가짐');

    await guard.restore(`cmd-${cmd.id}`);

    expect(await fs.readFile(path.join(ws, 'data.csv'), 'utf8')).toBe('a,b');
    expect(await exists(path.join(ws, 'junk.txt'))).toBe(false);
  });

  it('[task:desktop-assistant:T-07] 백업 폴더는 작업 폴더 안에 둘 수 없다', () => {
    expect(() => new WorkspaceGuard('/tmp/ws', '/tmp/ws/.backup')).toThrow(OutsideWorkspaceError);
  });
});
