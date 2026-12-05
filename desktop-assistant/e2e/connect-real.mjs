// 실제 앱 화면의 [연결 확인] 으로 이 컴퓨터에 로그인된 계정마다 짧은 고정 문구 요청을 한 번씩 보낸다.
// 앱이 쓰는 경로 그대로다: CLI 찾기 → 키 환경변수를 지운 자식 환경 → 읽기 전용·도구 없음 → 구조화 응답 해석.
// 인증 정보·계정 식별자는 남기지 않고 화면의 연결 방식 글자와 성공 여부만 기록한다.
// 사용: npm run build && node e2e/connect-real.mjs <결과 폴더> [codex,claude,gemini]
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] ?? path.join(os.tmpdir(), 'da-connect-real'));
const only = (process.argv[3] ?? 'codex,claude,gemini').split(',');
await fs.mkdir(out, { recursive: true });
const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'da-real-'));
const env = { ...process.env, DA_USER_DATA: userData };
for (const k of Object.keys(env)) if (/API_KEY|AUTH_TOKEN/.test(k)) delete env[k];

const app = await electron.launch({ args: [root], env, cwd: root });
const page = await app.firstWindow();
await page.setViewportSize({ width: 1440, height: 900 });
await page.locator('.provider').first().waitFor({ timeout: 90_000 });
await page.screenshot({ path: path.join(out, '연결-전.png') });
const names = { codex: 'Codex', claude: 'Claude Code', gemini: 'Gemini' };
const results = [];
for (const id of only) {
  const card = page.locator('.provider', { has: page.getByRole('heading', { name: names[id], exact: true }) });
  const accountRow = card.locator('.conn-row').first();
  const state = (await accountRow.locator('.state').innerText()).trim();
  const button = accountRow.getByRole('button', { name: '연결 확인' });
  if (!(await button.count())) {
    results.push({ provider: id, screenState: state, requested: false });
    continue;
  }
  const started = Date.now();
  await button.click();
  const toast = page.locator('#toast:not([hidden])');
  await toast.waitFor({ timeout: 600_000 });
  const text = await toast.innerText();
  const ok = text.includes('실제 응답을 받았습니다');
  const kind = ok ? 'success' : (/한도|limit|quota/i.test(text) ? 'limit' : /로그인|auth/i.test(text) ? 'auth' : 'other');
  results.push({ provider: id, screenState: state, requested: true, ok, kind, seconds: Math.round((Date.now() - started) / 1000), toast: ok ? text : undefined });
  await page.screenshot({ path: path.join(out, `연결-${id}.png`) });
  await page.locator('#toast').evaluate((el) => (el.hidden = true));
}
await app.close();
await fs.writeFile(path.join(out, 'result.json'), JSON.stringify(results, null, 2));
await fs.rm(userData, { recursive: true, force: true });
console.log(JSON.stringify(results, null, 2));
