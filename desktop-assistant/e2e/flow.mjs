// 실제 앱 화면을 Electron 으로 띄워 비개발자 흐름을 끝까지 눌러 본다(가짜 CLI 사용, AI 과금 없음).
//   새 도구 만들기 → 미리보기 → 질문 → 조건 바꾸기(취소 제외) → 새 파일로 다시 실행 → 앱 재시작 후 복원
// 사용: npm run build && node e2e/flow.mjs <스크린샷 폴더>
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.resolve(process.argv[2] ?? path.join(os.tmpdir(), 'da-e2e-shots'));
await fs.mkdir(shots, { recursive: true });
const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'da-e2e-data-'));
const env = { ...process.env, DA_USER_DATA: userData, DA_FAKE_CLI: path.join(root, 'tests', 'fixtures', 'fake-cli.mjs') };
const newFile = path.join(root, 'examples', '주문-새파일.csv');
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
};

async function launch() {
  // DA_APP_EXEC 를 주면 묶은 설치본 실행 파일로 띄운다(asar 안 경로 확인용)
  const app = process.env.DA_APP_EXEC
    ? await electron.launch({ executablePath: path.resolve(process.env.DA_APP_EXEC), args: [], env, cwd: root })
    : await electron.launch({ args: [root], env, cwd: root });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForLoadState('domcontentloaded');
  return { app, page };
}

const statusPill = (page) => page.locator('.head-actions .pill');

let { app, page } = await launch();
await page.getByRole('heading', { name: '어떤 AI 와 일할까요?' }).waitFor();
await page.locator('.provider').first().waitFor();
await page.screenshot({ path: path.join(shots, '01-연결.png') });
check('첫 화면이 AI 연결 화면이다', true);

await page.getByRole('button', { name: '＋ 새 도구 만들기' }).click();
await page.getByRole('button', { name: '예시 주문 파일 쓰기' }).click();
await page.locator('select').selectOption('claude:account');
await page.screenshot({ path: path.join(shots, '02-새-도구.png') });
await page.getByRole('button', { name: '도구 만들기 시작' }).click();
await statusPill(page).filter({ hasText: '완료' }).waitFor({ timeout: 30_000 });
await page.locator('table tbody tr').first().waitFor();
const firstCounts = await page.locator('.chips').innerText();
check('예시 파일로 미리보기와 이유가 나온다', /지연 4/.test(firstCounts) && (await page.locator('td.reason').count()) === 6, firstCounts.replace(/\n/g, ' '));
await page.screenshot({ path: path.join(shots, '03-미리보기.png') });

await page.getByLabel('질문하기').fill('왜 A-1002 가 지연이야?');
await page.getByRole('button', { name: '묻기' }).click();
await page.locator('.msg.assistant').first().waitFor({ timeout: 20_000 });
check('질문하면 작업 기록을 근거로 답한다', /근거/.test(await page.locator('.msg.assistant').first().innerText()));

await page.getByLabel('조건 바꾸기').fill('취소된 주문은 빼줘');
await page.getByRole('button', { name: '반영' }).click();
await page.locator('.chips').filter({ hasText: '제외 1' }).waitFor({ timeout: 30_000 });
await statusPill(page).filter({ hasText: '완료' }).waitFor({ timeout: 30_000 });
const cancelledRow = await page.locator('tr', { hasText: 'A-1004' }).innerText();
check('조건을 바꾸면 미리보기에 반영된다(취소 주문 제외)', cancelledRow.includes('제외') && cancelledRow.includes('취소'), cancelledRow.replace(/\s+/g, ' '));
await page.getByRole('button', { name: '제외 1' }).click();
await page.screenshot({ path: path.join(shots, '04-조건-반영.png') });

await app.evaluate(({ dialog }, file) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
}, newFile);
await page.getByRole('button', { name: '새 파일로 다시 실행' }).click();
await page.locator('.card-head small', { hasText: '주문-새파일.csv' }).waitFor({ timeout: 20_000 });
const rerunText = await page.locator('table tbody').innerText();
check('새 파일로 다시 실행된다', rerunText.includes('B-2002') && rerunText.includes('제외'));
await page.screenshot({ path: path.join(shots, '05-새-파일-실행.png') });

const changes = await page.locator('.changes li').count();
check('되돌릴 수 있는 변경 목록이 보인다', changes > 0, `${changes}개`);
await app.close();

({ app, page } = await launch());
await page.locator('.head-actions .pill').waitFor();
const restoredTitle = await page.locator('h1').innerText();
const restoredRules = await page.locator('.rules').first().innerText();
const restoredPreview = await page.locator('.card-head small').innerText();
check('앱을 다시 열면 프로젝트·결정·결과가 복원된다', restoredTitle === '지연 주문 찾기' && restoredRules.includes('취소') && restoredPreview.includes('주문-새파일.csv'), `${restoredTitle} / ${restoredPreview}`);
await page.screenshot({ path: path.join(shots, '06-다시-열기.png') });
await app.close();

await fs.writeFile(path.join(shots, 'result.json'), JSON.stringify(results, null, 2));
await fs.rm(userData, { recursive: true, force: true });
process.exit(results.every((r) => r.ok) ? 0 : 1);
