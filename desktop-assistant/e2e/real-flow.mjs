// 실제 모델(이 컴퓨터에 로그인된 Claude 구독)로 앱 화면 흐름을 한 번 돌리고 기대 행과 비교한다. 요청은 5번(규칙·도구 ×2, 질문 1).
// API 키 환경변수는 지우고, 앱에는 자동 재시도가 없다. DA_CLI_DIR 로 요청 수를 세는 래퍼를 줄 수 있다.
// 사용: npm run build && DA_CLI_DIR=<래퍼 폴더> node e2e/real-flow.mjs <결과 폴더>
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] ?? path.join(os.tmpdir(), 'da-real-flow'));
await fs.mkdir(out, { recursive: true });
const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'da-realflow-'));
const env = { ...process.env, DA_USER_DATA: userData };
for (const k of Object.keys(env)) if (/API_KEY|AUTH_TOKEN/.test(k)) delete env[k];
const MODEL_WAIT = 600_000;

const expectedFirst = { 'A-1001': '정상', 'A-1002': '지연', 'A-1003': '지연', 'A-1004': '지연', 'A-1005': '정상', 'A-1006': '지연' };
const expectedAfter = { ...expectedFirst, 'A-1004': '제외' };
const expectedNew = { 'B-2001': '지연', 'B-2002': '제외', 'B-2003': '정상' };
const report = {};

async function tableLabels(page) {
  return page.locator('table tbody tr').evaluateAll((trs) =>
    Object.fromEntries(trs.map((tr) => [tr.cells[0].innerText.trim(), { label: tr.querySelector('.label-tag')?.innerText.trim(), reason: tr.querySelector('td.reason')?.innerText.trim() }])),
  );
}
function compare(name, got, want) {
  const diff = Object.entries(want).filter(([k, v]) => got[k]?.label !== v).map(([k, v]) => `${k}: 기대 ${v} / 실제 ${got[k]?.label ?? '없음'}`);
  report[name] = { ok: diff.length === 0, diff, rows: got };
  console.log(`${diff.length ? '❌' : '✅'} ${name}${diff.length ? ` — ${diff.join(', ')}` : ''}`);
}

const app = await electron.launch({ args: [root], env, cwd: root });
const page = await app.firstWindow();
await page.setViewportSize({ width: 1440, height: 900 });
await page.locator('.provider').first().waitFor({ timeout: 90_000 });
await page.getByRole('button', { name: '＋ 새 도구 만들기' }).click();
await page.getByRole('button', { name: '예시 주문 파일 쓰기' }).click();
await page.locator('select').selectOption('claude:account');
await page.getByRole('button', { name: '도구 만들기 시작' }).click();
const pill = page.locator('.head-actions .pill');
await pill.filter({ hasText: /완료|문제 있음|AI 선택 필요/ }).waitFor({ timeout: MODEL_WAIT });
report.firstStatus = await pill.innerText();
report.rules = await page.locator('.rules').first().innerText().catch(() => '');
compare('처음 결과', await tableLabels(page), expectedFirst);
await page.screenshot({ path: path.join(out, '실제-1-처음.png') });

await page.getByLabel('질문하기').fill('A-1002 는 왜 지연으로 판정됐어?');
await page.getByRole('button', { name: '묻기' }).click();
const answer = page.locator('.msg.assistant').first();
await answer.waitFor({ timeout: MODEL_WAIT });
report.answer = await answer.innerText();
console.log(`질문 답변: ${report.answer.replace(/\n/g, ' ')}`);

await page.getByLabel('조건 바꾸기').fill('취소된 주문은 빼줘');
await page.getByRole('button', { name: '반영' }).click();
await page.locator('.step.running, .pill.running').first().waitFor({ timeout: 30_000 }).catch(() => undefined);
await pill.filter({ hasText: /완료|문제 있음|AI 선택 필요/ }).waitFor({ timeout: MODEL_WAIT });
compare('취소 제외 후 결과', await tableLabels(page), expectedAfter);
await page.screenshot({ path: path.join(out, '실제-2-조건.png') });

await app.evaluate(({ dialog }, file) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
}, path.join(root, 'examples', '주문-새파일.csv'));
await page.getByRole('button', { name: '새 파일로 다시 실행' }).click();
await page.locator('.card-head small', { hasText: '주문-새파일.csv' }).waitFor({ timeout: 60_000 });
compare('새 파일 재실행', await tableLabels(page), expectedNew);
await page.screenshot({ path: path.join(out, '실제-3-새파일.png') });
await app.close();
await fs.writeFile(path.join(out, 'result.json'), JSON.stringify(report, null, 2));
await fs.rm(userData, { recursive: true, force: true });
