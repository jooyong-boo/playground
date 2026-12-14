import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

// Only the translator is simulated. Run the popup and content scripts in their
// actual Chrome extension contexts, including registration across navigations.
function fakeEngine() {
  const root = document.documentElement;
  const calls = [];
  self.Translator = {
    availability: async () => root.dataset.model || 'available',
    async create({ sourceLanguage, targetLanguage }) {
      if (root.dataset.needsClick && !root.dataset.clicked) {
        document.addEventListener('click', () => { root.dataset.clicked = 'yes'; }, { capture: true, once: true });
        throw new DOMException('Click first', 'NotAllowedError');
      }
      if (sourceLanguage !== 'en' || targetLanguage !== 'ko') throw Error('wrong language');
      return {
        async translate(text) {
          calls.push(text);
          root.dataset.calls = JSON.stringify(calls);
          if (text === 'Delayed') await new Promise(resolve => setTimeout(resolve, 400));
          if (text === 'Try again' && calls.filter(t => t === text).length === 1) throw Error('busy');
          return '한글 ' + text;
        },
        destroy() {},
      };
    },
  };
}

let context, page, popup, dir, popupUrl;
const url = 'https://fixture.test/';
const waitFor = (selector, text) => page.waitForFunction(
  ([s, t]) => document.querySelector(s)?.textContent === t, [selector, text]
);
const calls = () => page.evaluate(() => JSON.parse(document.documentElement.dataset.calls || '[]'));
const toggle = () => popup.locator('#toggle').click();
const openPopup = () => popup.goto(popupUrl);

before(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'translation-test-')));
  await cp('extension', dir, { recursive: true });
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json')));
  manifest.host_permissions = ['https://fixture.test/*'];
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest));
  const content = join(dir, 'content.js');
  await writeFile(content, `(${fakeEngine})();\n` + await readFile(content, 'utf8'));
  const id = createHash('sha256').update(dir).digest('hex').slice(0, 32)
    .replace(/./g, n => 'abcdefghijklmnop'[parseInt(n, 16)]);
  popupUrl = 'chrome-extension://' + id + '/popup.html';
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    args: ['--disable-extensions-except=' + dir, '--load-extension=' + dir],
  });
  context.setDefaultTimeout(3000);
  await context.route(url + '**', route => route.fulfill({
    contentType: 'text/html',
    body: '<html lang="en"><body><article>Article</article><p>Comment</p></body></html>',
  }));
});

beforeEach(async () => {
  page = await context.newPage();
  await page.goto(url);
  popup = await context.newPage();
  // A popup opened as a test tab isn't the target tab.
  await popup.addInitScript(() => {
    if (location.protocol !== 'chrome-extension:') return;
    const query = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = () => query({ url: 'https://fixture.test/*' });
  });
  await openPopup();
});
afterEach(async () => {
  await popup.evaluate(() => chrome.scripting.unregisterContentScripts());
  await popup.close();
  await page.close();
});
after(async () => {
  await context?.close();
  if (dir) await rm(dir, { recursive: true });
});

test('[task:keep-translated:T-01] 팝업으로 영한 번역을 켜면 본문과 댓글을 번역한다', async () => {
  await toggle();
  await waitFor('article', '한글 Article');
  await waitFor('p', '한글 Comment');
  assert.equal(await popup.locator('#toggle').innerText(), '번역 끄기');
});

test('[task:keep-translated:T-02] 모델 다운로드와 지원 불가 상태를 구분하고 조치를 안내한다', async () => {
  for (const [state, message] of [['downloadable', /다운로드.*(누르|클릭|켜기)/], ['unavailable', /사용할 수 없.*확인/]]) {
    await page.evaluate(value => document.documentElement.dataset.model = value, state);
    await openPopup();
    await popup.locator('#status').filter({ hasText: message }).waitFor();
  }
  assert.ok(await popup.locator('#toggle').isDisabled());
});

test('[task:keep-translated:T-03] 스크롤, 늦게 추가된 글, 숨긴 답글, 열린 섀도 루트를 감지한다', async () => {
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend',
    '<div style="height:4000px"></div><section>Below</section><div hidden>Reply</div>'));
  await toggle();
  await page.locator('section').scrollIntoViewIfNeeded();
  await waitFor('section', '한글 Below');
  await page.evaluate(() => {
    document.querySelector('[hidden]').hidden = false;
    document.body.insertAdjacentHTML('beforeend', '<aside>Added</aside><div id="host"></div>');
    document.querySelector('#host').attachShadow({mode:'open'}).innerHTML = '<span>Nested</span>';
  });
  await waitFor('section + div', '한글 Reply');
  await waitFor('aside', '한글 Added');
  await page.waitForFunction(() => document.querySelector('#host').shadowRoot.textContent === '한글 Nested');
});

test('[task:keep-translated:T-04] 재생성된 원문을 재호출 없이 복구한다', async () => {
  await toggle();
  await waitFor('p', '한글 Comment');
  await page.evaluate(() => document.querySelector('p').outerHTML = '<p>Comment</p>');
  await waitFor('p', '한글 Comment');
  assert.equal((await calls()).filter(t => t === 'Comment').length, 1);
});

test('[task:keep-translated:T-05] 같은 노드를 재사용해도 오래된 응답이 새 글을 덮지 않는다', async () => {
  await page.evaluate(() => document.querySelector('p').textContent = 'Delayed');
  await toggle();
  await page.waitForFunction(() => document.documentElement.dataset.calls?.includes('Delayed'));
  await page.evaluate(() => document.querySelector('p').firstChild.data = 'Updated');
  await waitFor('p', '한글 Updated');
  await page.waitForTimeout(480);
  assert.equal(await page.locator('p').textContent(), '한글 Updated');
});

test('[task:keep-translated:T-06] 실패한 문단만 재시도한다', async () => {
  await page.evaluate(() => document.querySelector('p').textContent = 'Try again');
  await toggle();
  await waitFor('p', '한글 Try again');
  assert.deepEqual((await calls()).sort(), ['Article', 'Try again', 'Try again']);
});

test('[task:keep-translated:T-07] 사이트 설정을 저장해 글 이동, 새로고침, 새 탭에 적용한다', async () => {
  await popup.locator('#always').check();
  await waitFor('p', '한글 Comment');
  await page.evaluate(() => {
    history.pushState({}, '', '/second');
    document.body.innerHTML = '<p>Another</p>';
  });
  await waitFor('p', '한글 Another');
  await page.reload();
  await waitFor('article', '한글 Article');
  await page.close();
  page = await context.newPage();
  await page.goto(url + 'third');
  await waitFor('article', '한글 Article');
  await openPopup();
  await popup.locator('#always:checked').waitFor();
  await toggle();
  await waitFor('article', 'Article');
  await popup.locator('#toggle').filter({ hasText: '번역 켜기' }).waitFor();
  assert.equal(await popup.locator('#always').isChecked(), false);
  await page.reload();
  await page.waitForTimeout(350);
  assert.equal(await page.locator('article').textContent(), 'Article');
  assert.equal(await popup.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).length), 0);
});

test('[task:keep-translated:T-08] 끄면 최신 원문을 보존하고 처리 중이거나 새로 생긴 글은 건드리지 않는다', async () => {
  await toggle();
  await waitFor('p', '한글 Comment');
  await page.evaluate(() => {
    document.querySelector('article').textContent = 'Delayed';
    document.querySelector('p').firstChild.data = 'Edited';
  });
  await page.waitForFunction(() => document.documentElement.dataset.calls.includes('Delayed'));
  await toggle();
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<aside>New</aside>'));
  await page.waitForTimeout(550);
  assert.deepEqual(await page.locator('article,p,aside').allTextContents(), ['Delayed', 'Edited', 'New']);
});

test('[task:keep-translated:T-09] 입력 영역, 코드, 제외 영역과 그 자식은 요청에서도 제외한다', async () => {
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', `
    <input value="Input"><textarea>Draft</textarea><div contenteditable><p>Typing</p><span contenteditable="false">@Alice</span></div>
    <pre>Block</pre><code>Code</code><div translate="no"><b>Skip</b></div>
    <span class="notranslate">Hidden</span><i>한글만</i>`));
  await toggle();
  await waitFor('p', '한글 Comment');
  await page.waitForTimeout(200);
  assert.deepEqual((await calls()).sort(), ['Article', 'Comment']);
  assert.equal(await page.locator('input').inputValue(), 'Input');
  assert.equal(await page.locator('div[contenteditable]').textContent(), 'Typing@Alice');
});

test('[task:keep-translated:T-08] 임시로 떼어 둔 댓글도 끈 뒤 다시 붙이면 원문이다', async () => {
  await toggle();
  await waitFor('p', '한글 Comment');
  await page.evaluate(() => {
    window.held = document.querySelector('p');
    held.remove();
  });
  await toggle();
  await page.evaluate(() => document.body.append(held));
  assert.equal(await page.locator('p').textContent(), 'Comment');
});

test('[task:keep-translated:T-09] 본문이 편집기로 바뀌면 즉시 원문으로 되돌리고 사용자 수정을 보존한다', async () => {
  await toggle();
  await waitFor('p', '한글 Comment');
  await page.evaluate(() => document.querySelector('p').contentEditable = 'true');
  await waitFor('p', 'Comment');
  await page.locator('p').fill('User draft');
  await toggle();
  assert.equal(await page.locator('p').textContent(), 'User draft');
});

test('[task:keep-translated:T-03] 같은 글을 다시 넣는 사이트와 끝없이 서로 덮어쓰지 않는다', async () => {
  await page.evaluate(() => {
    const p = document.querySelector('p');
    window.resets = 0;
    new MutationObserver(() => {
      if (p.textContent !== 'Comment' && window.resets++ < 20) p.textContent = 'Comment';
    }).observe(p, { subtree: true, characterData: true, childList: true });
  });
  await toggle();
  await page.waitForFunction(() => window.resets > 0);
  await page.waitForTimeout(300);
  assert.ok(await page.evaluate(() => window.resets < 10));
  await waitFor('p', '한글 Comment');
});

test('[task:keep-translated:T-03] 글자가 보이지만 자체 영역이 없는 표시 요소도 번역한다', async () => {
  await page.evaluate(() => document.querySelector('p').style.display = 'contents');
  await toggle();
  await waitFor('p', '한글 Comment');
});

test('[task:keep-translated:T-02] 페이지 클릭이 필요하면 안내하고 클릭 후 번역을 시작한다', async () => {
  await page.evaluate(() => document.documentElement.dataset.needsClick = 'yes');
  await toggle();
  await popup.locator('#status').filter({ hasText: /페이지.*클릭/ }).waitFor();
  await page.locator('article').click();
  await waitFor('p', '한글 Comment');
});
