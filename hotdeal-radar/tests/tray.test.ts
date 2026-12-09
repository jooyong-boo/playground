import { describe, expect, it, vi } from 'vitest';
import { LABEL, start, stop, trayMenu, type ServiceDeps, type TrayItem, type TrayStatus } from '../src/service.js';

const statusUrl = 'http://127.0.0.1:8787/status';
const labels = (items: TrayItem[]) => items.map((i) => ('separator' in i ? '---' : i.label));
const ok: TrayStatus = { sources: [{ id: 'ruliweb', enabled: true, state: 'ok' }, { id: 'ppomppu', enabled: true, state: 'ok' }] };

function deps(files: string[] = []) {
  const calls: string[] = [];
  const d: ServiceDeps = {
    uid: 501,
    run: vi.fn(async (cmd: string, args: string[]) => (calls.push([cmd, ...args].join(' ')), { code: 0, stdout: '' })),
    writeFile: vi.fn(),
    removeFile: vi.fn(),
    readFile: vi.fn(async () => null),
    exists: vi.fn(async (p: string) => files.includes(p)),
    health: vi.fn(async () => true),
  };
  return { d, calls };
}
const paths = { nodePath: '/n', workDir: '/w', envFile: '/w/.env', logPath: '/w/l', plistPath: `/L/${LABEL}.plist` };

describe('메뉴바 메뉴', () => {
  it('[task:hotdeal-radar-app:T-01] 상태(정상/오류 출처 n개/꺼짐)·최근 알림 10건·켜기/끄기·/status 열기·앱 종료가 /status 응답으로 정해진다', () => {
    const recent = Array.from({ length: 12 }, (_, i) => ({ title: `상품 ${i}`, payable: 10_000 + i, url: `https://shop.example/${i}` }));
    const running = trayMenu({ installed: true, status: ok, recent, statusUrl });
    expect(running.title).toBe('핫딜 레이더: 정상');
    const items = running.items;
    expect(items[0]).toEqual({ label: '핫딜 레이더: 정상', enabled: false });
    const deals = items.filter((i) => 'url' in i && i.url?.startsWith('https://shop.example/'));
    expect(deals).toHaveLength(10);
    expect(deals[0]).toEqual({ label: '상품 0 · 10,000원', url: 'https://shop.example/0' });
    expect(labels(items)).toEqual(expect.arrayContaining(['끄기', '/status 열기', '앱 종료 (수집은 계속)']));
    expect(items).toContainEqual({ label: '/status 열기', url: statusUrl });
    expect(labels(items)).not.toContain('켜기');

    const broken = trayMenu({
      installed: true,
      status: { sources: [{ id: 'ruliweb', enabled: false, state: 'blocked' }, { id: 'ppomppu', enabled: true, state: 'error' }, { id: 'x', enabled: true, state: 'ok' }] },
      recent: [
        { title: '링크 없음', payable: null, url: null },
        { title: '파일 링크', payable: null, url: 'file:///System/Applications/Calculator.app' },
      ],
      statusUrl,
    });
    expect(broken.title).toBe('핫딜 레이더: 오류 출처 2개');
    expect(broken.items).toContainEqual({ label: '링크 없음', enabled: false });
    expect(broken.items).toContainEqual({ label: '파일 링크', enabled: false }); // http(s) 가 아니면 열지 않는다

    const off = trayMenu({ installed: true, status: null, recent: [], statusUrl });
    expect(off.title).toBe('핫딜 레이더: 꺼짐');
    expect(labels(off.items)).toContain('켜기');
    expect(labels(off.items)).not.toContain('끄기');
    expect(labels(off.items)).not.toContain('/status 열기');
    expect(off.items).toContainEqual({ label: '최근 알림 없음', enabled: false });
  });

  it('[task:hotdeal-radar-app:T-03] 켜기/끄기는 launchd 서비스를 올리고 내리며, 설치 전에는 "서비스 설치"만 보인다', async () => {
    const installed = deps([paths.plistPath]);
    await start(installed.d, paths);
    await stop(installed.d);
    expect(installed.calls).toEqual([`launchctl bootstrap gui/501 ${paths.plistPath}`, `launchctl bootout gui/501/${LABEL}`]);

    const missing = deps();
    await expect(start(missing.d, paths)).rejects.toThrow(/설치/);
    expect(missing.calls).toEqual([]);

    const fresh = trayMenu({ installed: false, status: null, recent: [], statusUrl });
    expect(fresh.title).toBe('핫딜 레이더: 설치 안 됨');
    expect(fresh.items).toContainEqual({ label: '서비스 설치', action: 'install' });
    expect(labels(fresh.items)).not.toContain('켜기');
    expect(fresh.items.find((i) => 'label' in i && i.action === 'quit')).toEqual({ label: '앱 종료 (수집은 계속)', action: 'quit' });
  });
});
