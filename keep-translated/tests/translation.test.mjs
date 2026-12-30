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
    async create({ sourceLanguage, targetLanguage, signal }) {
      root.dataset.created = String(Number(root.dataset.created || 0) + 1);
      if (root.dataset.slowOpen) {
        await new Promise((resolve, reject) => signal?.addEventListener('abort', () => {
          root.dataset.cancelled = 'yes';
          reject(signal.reason);
        }, { once: true }));
      }
      if (root.dataset.needsClick && !root.dataset.clicked) {
        document.addEventListener('click', () => { root.dataset.clicked = 'yes'; }, { capture: true, once: true });
        throw new DOMException('Click first', 'NotAllowedError');
      }
      if (sourceLanguage !== 'en' || targetLanguage !== 'ko') throw Error('wrong language');
      return {
        async translate(text) {
          calls.push(text);
          root.dataset.calls = JSON.stringify(calls);
          if (text === 'Retry old now.') {
            await new Promise(resolve => setTimeout(resolve, 120));
            throw Error('busy');
          }
          if (text === 'Retry fresh now.') await new Promise(resolve => setTimeout(resolve, 200));
          if (text === 'Delayed') await new Promise(resolve => setTimeout(resolve, 400));
          if (text === 'Try again' && calls.filter(t => t === text).length === 1) throw Error('busy');
          const result = JSON.parse(root.dataset.translations || '{}')[text];
          if (result) return result;
          return '한글 ' + text;
        },
        destroy() { root.dataset.destroyed = "yes"; },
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

test('[task:keep-translated-paragraph:T-01] 문장 전체를 읽고 한국어 어순에 맞춰 링크를 배치한다', async () => {
  await page.evaluate(() => {
    document.querySelector('p').innerHTML = 'I bought this <a href="/product">keyboard</a> yesterday.';
    document.documentElement.dataset.translations = JSON.stringify({
      'I bought this keyboard yesterday.': '어제 이 키보드를 샀어요.',
      'I bought this [keyboard] yesterday.': '어제 이 [키보드]를 샀습니다.',
      keyboard: '건반',
    });
  });
  await toggle();
  await waitFor('p', '어제 이 키보드를 샀어요.');
  assert.equal(await page.locator('p a').innerText(), '키보드');
  assert.ok((await calls()).includes('I bought this keyboard yesterday.'));
});

test('[task:keep-translated-paragraph:T-02] 링크와 강조는 원래 요소로 남고 인라인 코드는 번역기에 보내지 않는다', async () => {
  await page.evaluate(() => {
    document.querySelector('p').innerHTML = 'Read <a href="/docs">the guide</a> and <strong>then</strong> run <code>npm ci</code>.';
    window.link = document.querySelector('a');
    link.onclick = event => { event.preventDefault(); window.visited = link.pathname; };
    document.documentElement.dataset.translations = JSON.stringify({
      'Read the guide and then run ZXQA.': '안내서를 읽고 그다음에 ZXQA를 실행하세요.',
      'Read [the guide] and «then» run 【ZXQA】.': '[안내서]를 읽고 «그다음에» 【ZXQA】를 실행하세요.',
    });
  });
  await toggle();
  await waitFor('p', '안내서를 읽고 그다음에 npm ci를 실행하세요.');
  assert.equal(await page.locator('strong').innerText(), '그다음에');
  assert.equal(await page.locator('code').innerText(), 'npm ci');
  assert.equal(await page.locator('a').innerText(), '안내서');
  await page.locator('a').click();
  assert.deepEqual(await page.evaluate(() => [link === document.querySelector('a'), visited]), [true, '/docs']);
  assert.ok(!(await calls()).some(text => text.includes('npm ci')));
});

test('[task:keep-translated-paragraph:T-03] 새 댓글의 링크만 바뀌어도 전체 문맥을 갱신하고 최신 원문을 복원한다', async () => {
  await toggle();
  await waitFor('p', '한글 Comment');
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<p id="reply">Try <a href="/a">one</a> now.</p>'));
  await waitFor('#reply', '한글 Try one now.');
  await page.evaluate(() => document.querySelector('#reply a').firstChild.data = 'two');
  await waitFor('#reply', '한글 Try two now.');
  assert.ok((await calls()).includes('Try two now.'));
  await toggle();
  assert.equal(await page.locator('#reply').innerHTML(), 'Try <a href="/a">two</a> now.');
});

test('[task:keep-translated-paragraph:T-03] 번역한 일반 문장에 링크를 덧붙여도 원문으로 묶고 끄면 중복 없이 복원한다', async () => {
  await page.evaluate(() => document.querySelector('p').firstChild.data += ' ');
  await toggle();
  await waitFor('p', '한글 Comment ');
  await page.evaluate(() => document.querySelector('p').insertAdjacentHTML('beforeend', '<a href="/edit">edit</a>.'));
  await page.waitForFunction(() => JSON.parse(document.documentElement.dataset.calls).includes('Comment edit.'));
  await waitFor('p', '한글 Comment edit.');
  await toggle();
  assert.equal(await page.locator('p').innerHTML(), 'Comment <a href="/edit">edit</a>.');
});

test('[task:keep-translated-paragraph:T-02] 번역기가 코드 자리표시자를 중복하면 문장에 노출하지 않는다', async () => {
  await page.evaluate(() => {
    document.querySelector('p').innerHTML = 'Use <code>npm ci</code> now.';
    document.documentElement.dataset.translations = JSON.stringify({
      'Use ZXQA now.': 'ZXQA 대신 ZXQA를 쓰세요.',
      'Use [ZXQA] now.': 'ZXQA 대신 [ZXQA]를 쓰세요.',
    });
  });
  await toggle();
  await page.waitForFunction(() => /[가-힣]/.test(document.querySelector('p').textContent));
  assert.doesNotMatch(await page.locator('p').innerText(), /ZXQA/);
  assert.equal(await page.locator('code').innerText(), 'npm ci');
});

test('[task:keep-translated-paragraph:T-03] 문단의 상위 편집기가 닫히면 번역이 다시 시작된다', async () => {
  await page.evaluate(() => document.body.innerHTML = '<div><p>See <b>more</b> now.</p></div>');
  await toggle();
  await waitFor('p', '한글 See more now.');
  await page.evaluate(() => document.querySelector('div').contentEditable = 'true');
  await waitFor('p', 'See more now.');
  await page.evaluate(() => document.querySelector('div').contentEditable = 'false');
  await waitFor('p', '한글 See more now.');
});

test('[task:keep-translated-paragraph:T-01] 문두 링크 앞에 한국어가 생겨도 원래 링크를 유지하고 추가된 글은 끌 때 제거한다', async () => {
  await page.evaluate(() => {
    document.querySelector('p').innerHTML = '<a href="/guide">The guide</a> can be found here.';
    document.documentElement.dataset.translations = JSON.stringify({
      'The guide can be found here.': '여기에서 안내서를 찾을 수 있습니다.',
      '[The guide] can be found here.': '여기에서 [안내서]를 찾을 수 있습니다.',
    });
  });
  await toggle();
  await waitFor('p', '여기에서 안내서를 찾을 수 있습니다.');
  await page.waitForTimeout(250);
  assert.equal(await page.locator('p a').innerText(), '안내서');
  await toggle();
  assert.equal(await page.locator('p').innerHTML(), '<a href="/guide">The guide</a> can be found here.');
  assert.equal(await page.locator('p').evaluate(el => el.childNodes.length), 2);
});

test('[task:keep-translated-paragraph:T-03] 이전 문단의 마지막 재시도 실패가 다음 문단의 번역을 취소하지 않는다', async () => {
  await page.evaluate(() => document.querySelector('p').innerHTML = 'Retry <b>old</b> now.');
  await toggle();
  await page.waitForFunction(() => JSON.parse(document.documentElement.dataset.calls || '[]')
    .filter(t => t === 'Retry old now.').length === 3);
  await page.evaluate(() => document.querySelector('p b').textContent = 'fresh');
  await waitFor('p', '한글 Retry fresh now.');
});

test('[task:keep-translated-paragraph:T-03] 번역 결과가 링크로 시작해도 페이지 정규화 후 원문이 사라지지 않는다', async () => {
  await page.evaluate(() => {
    document.querySelector('p').innerHTML = 'Read <a href="/docs">the guide</a> now.';
    document.documentElement.dataset.translations = JSON.stringify({
      'Read the guide now.': '안내서를 지금 읽으세요.',
      'Read [the guide] now.': '[안내서]를 지금 읽으세요.',
    });
  });
  await toggle();
  await page.waitForFunction(() => document.querySelector('p').innerText.trim() === '안내서를 지금 읽으세요.');
  await page.evaluate(() => document.querySelector('p').normalize());
  await toggle();
  assert.equal(await page.locator('p').innerHTML(), 'Read <a href="/docs">the guide</a> now.');
});

test('[task:keep-translated-paragraph:T-01] 서식 순서가 뒤집힌 한국어에서도 링크와 강조를 맞게 연결하고 원래 순서로 복원한다', async () => {
  const html = 'I gave <strong>the book</strong> to <a href="/sam">Sam</a> yesterday.';
  await page.evaluate(source => {
    document.querySelector('p').innerHTML = source;
    window.sam = document.querySelector('a');
    document.documentElement.dataset.translations = JSON.stringify({
      'I gave the book to Sam yesterday.': '어제 샘에게 책을 줬어요.',
      'I gave [the book] to «Sam» yesterday.': '어제 «샘»에게 [책]을 줬어요.',
    });
  }, html);
  await toggle();
  await waitFor('p', '어제 샘에게 책을 줬어요.');
  await page.waitForTimeout(240);
  assert.equal(await page.locator('a').innerText(), '샘');
  assert.equal(await page.locator('strong').innerText(), '책');
  assert.ok(await page.evaluate(() => window.sam === document.querySelector('p').firstElementChild));
  await toggle();
  assert.equal(await page.locator('p').innerHTML(), html);
});

// Simulate the browser's page translation separately from the fallback API.
const selectAssist = () => popup.locator('#mode').selectOption('assist', { timeout: 900 });
async function assist() {
  await selectAssist();
  await toggle();
  await popup.locator('#toggle.on').waitFor();
}
async function nativeOn() {
  await page.evaluate(() => {
    document.documentElement.lang = 'ko';
    document.documentElement.classList.add('translated-ltr');
    document.querySelector('article').innerHTML = '<font dir="auto"><font dir="auto">본문</font></font>';
  });
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const modelCount = () => page.evaluate(() => Number(document.documentElement.dataset.created || 0));

test('[task:keep-translated-assist:T-01] 사이트에 저장한 보조 방식은 새로고침 후에도 원문에서 대기한다', async () => {
  await selectAssist();
  await popup.locator('#always').check();
  await popup.locator('#toggle.on').waitFor();
  await page.reload();
  await openPopup();
  await popup.locator('#always:checked').waitFor();
  assert.equal(await popup.locator('#mode').inputValue(), 'assist');
  assert.equal(await page.locator('article').textContent(), 'Article');
  await nativeOn();
  await page.waitForFunction(() => document.querySelector('p').textContent === '한글 Comment', null, {timeout:5500});
  await openPopup();
  await popup.locator('#toggle.on').waitFor();
  await toggle();
  await popup.locator('#toggle:not(.on)').waitFor();
  assert.equal(await popup.locator('#always').isChecked(), false);
});

test('[task:keep-translated-assist:T-02] 기본 번역 대기와 번역이 끝난 문단에는 기기 모델을 열지 않는다', async () => {
  await assist();
  await pause(3200);
  assert.equal(await modelCount(), 0);
  assert.equal(await page.locator('p').textContent(), 'Comment');
  await nativeOn();
  await page.evaluate(() => document.querySelector('p').innerHTML = '<font dir="auto">Chrome 댓글</font>');
  await pause(3300);
  assert.equal(await modelCount(), 0);
  assert.equal(await page.locator('p').textContent(), 'Chrome 댓글');
});

test('[task:keep-translated-assist:T-03] 확인한 크롬 번역을 같은 원문에 즉시 복원하며 모델을 쓰지 않는다', async () => {
  await assist();
  await nativeOn();
  await page.evaluate(() => document.querySelector('p').innerHTML = '<font dir="auto"><font dir="auto">댓글</font></font>');
  await pause(180);
  await page.evaluate(() => document.querySelector('p').outerHTML = '<p>Comment</p>');
  await waitFor('p', '댓글');
  assert.equal(await modelCount(), 0);
  await toggle();
  await waitFor('p', 'Comment');
  assert.equal(await page.locator('article').textContent(), '본문');
});

test('[task:keep-translated-assist:T-04] 화면에 들어온 댓글만 3초를 기다린 뒤 보완한다', async () => {
  await page.evaluate(() => document.querySelector('p').style.marginTop = '3000px');
  await assist();
  await nativeOn();
  await pause(3200);
  assert.equal(await modelCount(), 0);
  await page.bringToFront();
  await page.locator('p').scrollIntoViewIfNeeded();
  await pause(2700);
  assert.equal(await modelCount(), 0);
  await waitFor('p', '한글 Comment');
  assert.deepEqual(await calls(), ['Comment']);
  assert.equal(await modelCount(), 1);
});

test('[task:keep-translated-assist:T-05] 대기 중 끝난 크롬 번역과 처리 중 교체된 글은 덮어쓰지 않는다', async () => {
  await assist();
  await nativeOn();
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend','<aside>Delayed</aside>'));
  await pause(240);
  await page.evaluate(() => document.querySelector('p').textContent = '크롬이 번역한 댓글');
  await page.waitForFunction(() => document.documentElement.dataset.calls?.includes('Delayed'), null, {timeout:5000});
  await page.evaluate(() => document.querySelector('aside').firstChild.data = 'Different');
  await pause(580);
  assert.equal(await page.locator('aside').textContent(), 'Different');
  assert.equal(await page.locator('p').textContent(), '크롬이 번역한 댓글');
  assert.deepEqual(await calls(), ['Delayed']);
});

test('[task:keep-translated-assist:T-06] 입력과 코드 및 제외 문구는 보조 번역에도 보내지 않는다', async () => {
  await assist();
  await nativeOn();
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend',
    '<textarea>Draft</textarea><div contenteditable>Reply</div><pre>Command</pre><code>Code</code><span translate="no">Skip</span>'));
  await page.waitForFunction(() => document.querySelector('p').textContent === '한글 Comment', null, {timeout:5500});
  assert.deepEqual(await calls(), ['Comment']);
  assert.equal(await page.locator('div').textContent(), 'Reply');
});

test('[task:keep-translated-assist:T-07] 원문 보기와 보조 끄기는 확장 번역만 복원하고 모델을 종료한다', async () => {
  await assist();
  for (const action of ['original', 'stop']) {
    await nativeOn();
    await page.waitForFunction(() => document.querySelector('p').textContent === '한글 Comment', null, {timeout:5500});
    await page.evaluate(() => delete document.documentElement.dataset.destroyed);
    if (action === 'original') await page.evaluate(() => document.documentElement.classList.remove('translated-ltr'));
    else await toggle();
    await waitFor('p', 'Comment');
    assert.equal(await page.locator('article').textContent(), '본문');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.destroyed), 'yes');
  }
  await pause(3200);
  assert.equal(await modelCount(), 2);
  assert.equal(await page.locator('p').textContent(), 'Comment');
});

test('[task:keep-translated-assist:T-04] 자체 영역이 없는 댓글도 화면에 보일 때부터 기다린다', async () => {
  await page.evaluate(() => {
    document.querySelector('p').style.display = 'contents';
    document.querySelector('p').insertAdjacentHTML('beforebegin', '<div style="height:3200px"></div>');
  });
  await assist();
  await nativeOn();
  await pause(3300);
  assert.equal(await modelCount(), 0);
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await page.waitForFunction(() => document.querySelector('p').textContent === '한글 Comment', null, {timeout:5000});
});

test('[task:keep-translated-assist:T-02] 모델 다운로드를 기다리는 동안 번역이 끝나면 클릭해도 모델을 열지 않는다', async () => {
  await page.evaluate(() => document.documentElement.dataset.needsClick = 'yes');
  await assist();
  await nativeOn();
  await popup.locator('#status').filter({ hasText: /페이지 안을 한 번 클릭/ }).waitFor({timeout:5500});
  await page.evaluate(() => document.querySelector('p').textContent = '이미 완료된 번역');
  await page.locator('article').click();
  await pause(300);
  assert.equal(await modelCount(), 1);
  assert.equal(await page.locator('p').textContent(), '이미 완료된 번역');
});

test('[task:keep-translated-assist:T-04] 기기에서 번역했던 문장도 다시 나타나면 크롬 번역을 먼저 기다린다', async () => {
  await assist();
  await nativeOn();
  await page.waitForFunction(() => document.querySelector('p').textContent === '한글 Comment', null, {timeout:5200});
  await page.evaluate(() => document.querySelector('p').outerHTML = '<p>Comment</p>');
  await pause(300);
  assert.equal(await page.locator('p').textContent(), 'Comment');
  await page.evaluate(() => document.querySelector('p').innerHTML = '<font dir="auto">댓글</font>');
  await pause(3100);
  assert.equal(await page.locator('p').textContent(), '댓글');
});

test('[task:keep-translated-assist:T-03] 번역 시작과 동시에 교체한 문장을 기억하고 직전에 사라진 다른 글과 혼동하지 않는다', async () => {
  await assist();
  await nativeOn();
  await page.evaluate(() => {
    const p = document.querySelector('p');
    p.textContent = 'New';
    p.innerHTML = '<font dir="auto">새 글</font>';
  });
  await page.evaluate(() => {
    document.querySelector('article').textContent = 'Article';
    document.querySelector('p').textContent = 'Comment';
  });
  await pause(400);
  assert.equal(await page.locator('p').textContent(), 'Comment');
  assert.equal(await page.locator('article').textContent(), '본문');
});

test('[task:keep-translated-assist:T-05] 처리 중 같은 노드가 다른 글을 거쳐 원래 문자로 바뀌어도 다시 3초를 기다린다', async () => {
  await assist();
  await nativeOn();
  await page.evaluate(() => document.querySelector('p').textContent = 'Delayed');
  await page.waitForFunction(() => document.documentElement.dataset.calls?.includes('Delayed'), null, {timeout:5500});
  await page.evaluate(() => document.querySelector('p').firstChild.data = 'Other');
  await pause(80);
  await page.evaluate(() => document.querySelector('p').firstChild.data = 'Delayed');
  await pause(500);
  assert.equal(await page.locator('p').textContent(), 'Delayed');
});

test('[task:keep-translated-assist:T-01] 다시 연 팝업에서 보조를 끄고 단독 번역으로 전환한다', async () => {
  await assist();
  await openPopup();
  await popup.locator('#toggle.on').waitFor();
  await toggle();
  await popup.locator('#mode').selectOption('local');
  await popup.locator('#toggle').filter({ hasText: '번역 켜기' }).waitFor();
  await toggle();
  await waitFor('p', '한글 Comment');
});

test('[task:keep-translated-assist:T-04] 숨겨진 답글을 펼치면 자체 영역이 없는 글도 보완한다', async () => {
  await page.evaluate(() => document.querySelector('p').outerHTML =
    '<section hidden><span style="display:contents">Reply</span></section>');
  await assist();
  await nativeOn();
  await pause(300);
  await page.evaluate(() => document.querySelector('section').hidden = false);
  await page.waitForFunction(() => document.querySelector('span').textContent === '한글 Reply', null, {timeout:5000});
});

test('[task:keep-translated-assist:T-03] 늦은 기기 번역 실패가 새로 기억한 크롬 번역을 지우지 않는다', async () => {
  await assist();
  await nativeOn();
  await page.evaluate(() => document.querySelector('p').textContent = 'Retry old now.');
  await page.waitForFunction(() => document.documentElement.dataset.calls?.includes('Retry old now.'), null, {timeout:5000});
  await page.evaluate(() => document.querySelector('p').innerHTML = '<font dir="auto">댓글</font>');
  await pause(300);
  await page.evaluate(() => document.querySelector('p').textContent = 'Retry old now.');
  await waitFor('p', '댓글');
  assert.equal((await calls()).length, 1);
});

test('[task:keep-translated-assist:T-07] 기기 모델을 여는 도중 보조를 끄면 생성도 취소된다', async () => {
  await page.evaluate(() => document.documentElement.dataset.slowOpen = 'yes');
  await assist();
  await nativeOn();
  await page.waitForFunction(() => document.documentElement.dataset.created, null, {timeout:5000});
  await toggle();
  await popup.locator('#toggle:not(.on)').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.cancelled), 'yes');
  assert.deepEqual(await calls(), []);
});

test('[task:keep-translated-assist:T-07] 버튼이 추가된 문단도 링크 앞 원문과 새 버튼을 함께 보존한다', async () => {
  await assist();
  await nativeOn();
  await page.evaluate(() => {
    document.documentElement.dataset.translations = JSON.stringify({
      'See guide.': '가이드 보기',
      'See [guide].': '[가이드] 보기',
    });
    document.querySelector('p').innerHTML = 'See <a href="/guide">guide</a>.';
  });
  await page.waitForFunction(() => document.querySelector('p').textContent === '가이드 보기', null, {timeout:5200});
  await page.evaluate(() => document.querySelector('p').insertAdjacentHTML('afterbegin', '<button>추가</button>'));
  await toggle();
  await popup.locator('#toggle:not(.on)').waitFor();
  assert.equal(await page.locator('p').innerHTML(), '<button>추가</button>See <a href="/guide">guide</a>.');
});

test('[task:keep-translated-assist:T-04] 화면에 걸쳐 있는 긴 영역도 실제 글이 보일 때까지 기다린다', async () => {
  await assist();
  await nativeOn();
  await page.evaluate(() => document.querySelector('p').outerHTML =
    '<div id="thread"><div style="height:3000px"></div>Below</div>');
  await pause(3350);
  assert.equal(await modelCount(), 0);
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await page.waitForFunction(() => document.querySelector('#thread').textContent === '한글 Below', null, {timeout:5000});
});

test('[task:keep-translated-assist:T-04] CSS로 숨긴 댓글과 잘린 답글은 펼치기 전까지 모델을 열지 않는다', async () => {
  await assist();
  await nativeOn();
  await page.evaluate(() => document.querySelector('p').outerHTML =
    '<p style="visibility:hidden">Invisible</p><section style="height:0;overflow:hidden"><span style="display:contents">Collapsed</span></section>');
  await pause(3350);
  assert.equal(await modelCount(), 0);
  await page.evaluate(() => {
    document.querySelector('p').style.visibility = 'visible';
    document.querySelector('section').style.height = 'auto';
  });
  await page.waitForFunction(() => document.querySelector('span').textContent === '한글 Collapsed' &&
    document.querySelector('p').textContent === '한글 Invisible', null, {timeout:5000});
});

test('[task:keep-translated-assist:T-07] 링크와 뒤 문장 사이에 삽입된 버튼도 원문과 함께 보존한다', async () => {
  await assist();
  await nativeOn();
  await page.evaluate(() => {
    document.documentElement.dataset.translations = JSON.stringify({
      'Read docs now.': '문서를 읽으세요.',
      'Read [docs] now.': '[문서]를 읽으세요.',
    });
    document.querySelector('p').innerHTML = 'Read <a>docs</a> now.';
  });
  await page.waitForFunction(() => document.querySelector('p').textContent === '문서를 읽으세요.', null, {timeout:5200});
  await page.evaluate(() => document.querySelector('p a').insertAdjacentHTML('afterend', '<button>열기</button>'));
  await toggle();
  await popup.locator('#toggle:not(.on)').waitFor();
  assert.equal(await page.locator('p').innerHTML(), 'Read <a>docs</a><button>열기</button> now.');
});
