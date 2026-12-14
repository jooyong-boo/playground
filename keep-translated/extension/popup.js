const mode = document.querySelector('#mode');
const toggle = document.querySelector('#toggle');
const always = document.querySelector('#always');
const message = document.querySelector('#status');
const badge = document.querySelector('#badge');
let target, pattern, id, enabled, timer;

async function control(command) {
  const [frame] = await chrome.scripting.executeScript({
    target,
    func: async (command, mode) => {
      const controller = globalThis.keepTranslated;
      if (command === 'start') controller.start(mode);
      if (command === 'stop') controller.stop();
      return controller.status();
    },
    args: [command, mode.value],
  });
  return frame.result;
}

function render(status) {
  enabled = status.enabled;
  if (status.mode) mode.value = status.mode;
  mode.disabled = enabled;
  const assist = mode.value === 'assist';
  const { percent } = status;
  const state = !enabled && assist ? 'ready' : status.state;
  const labels = {
    ready: ['꺼짐', '보조를 켜고 크롬에서 이 페이지를 한국어로 번역하세요. 3초 뒤에도 남은 영어만 기기에서 번역합니다.'],
    waiting: ['대기 중', '페이지를 우클릭해 한국어로 번역하세요. 크롬 번역이 시작되면 자동으로 보완합니다.'],
    assisting: ['보조 중', '구글 번역을 유지하고 3초 뒤에도 남은 영어만 기기에서 번역합니다.'],
    available: ['꺼짐', '이 페이지의 글과 새로 나타나는 댓글을 기기에서 번역합니다.'],
    downloadable: ['준비 필요', '첫 사용 시 언어 모델을 다운로드합니다. 번역 켜기를 눌러 주세요.'],
    downloading: ['다운로드 중', '언어 모델을 다운로드하고 있어요. ' + (percent == null ? '잠시 기다려 주세요.' : percent + '%')],
    preparing: ['준비 중', '기기에서 번역기를 준비하고 있어요.'],
    activate: ['클릭 필요', '번역을 시작하려면 팝업을 닫고 페이지 안을 한 번 클릭하세요.'],
    running: ['켜짐', '새로 나타나는 글과 댓글도 이 기기에서 자동으로 번역합니다.'],
    unavailable: ['지원 안 됨', '이 페이지에서 번역기를 사용할 수 없어요. Chrome 버전과 저장 공간을 확인하세요.'],
    error: ['시작 실패', '모델을 열지 못했어요. 연결을 확인한 뒤 번역을 껐다가 다시 켜세요.'],
  };
  const [label, description] = labels[state] || labels.unavailable;
  badge.textContent = label;
  badge.classList.toggle('on', state === 'running' || state === 'assisting');
  if (message.textContent !== description) message.textContent = description;
  toggle.textContent = (assist ? '보조' : '번역') + (enabled ? ' 끄기' : ' 켜기');
  toggle.classList.toggle('on', enabled);
  toggle.disabled = state === 'unavailable';
  always.disabled = toggle.disabled && !always.checked;
  if (['preparing', 'downloading', 'activate', 'waiting', 'assisting'].includes(state)) {
    timer = setTimeout(() => control('status').then(render).catch(blocked), 500);
  }
}

function blocked() {
  badge.textContent = '사용 불가';
  message.textContent = '일반 웹페이지에서 사용하세요. 페이지를 이동했다면 팝업을 다시 열어 주세요.';
  mode.disabled = toggle.disabled = always.disabled = true;
}

async function disableAlways(status) {
  await chrome.scripting.unregisterContentScripts({ ids: [id] });
  always.checked = false;
  const removed = await chrome.permissions.remove({ origins: [pattern] }).catch(() => false);
  render(status);
  if (!removed) message.textContent = '자동 번역을 해제했어요. 사이트 접근 권한은 확장 프로그램 설정에서 확인하세요.';
}

async function change(siteSetting) {
  clearTimeout(timer);
  mode.disabled = toggle.disabled = always.disabled = true;
  try {
    if (siteSetting && always.checked) {
      if (!await chrome.permissions.request({ origins: [pattern] })) {
        always.checked = false;
        render(await control('status'));
        message.textContent = '권한을 허용해야 이 사이트를 방문할 때마다 번역할 수 있어요.';
        return;
      }
      await chrome.scripting.registerContentScripts([{
        id, matches: [pattern], js: ['content.js', mode.value === 'assist' ? 'assist.js' : 'auto.js'], persistAcrossSessions: true,
      }]);
      render(await control('start'));
    } else if (siteSetting) {
      await disableAlways(await control('status'));
    } else {
      const status = await control(enabled ? 'stop' : 'start');
      if (enabled && always.checked) await disableAlways(status);
      else render(status);
    }
  } catch {
    blocked();
  }
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = new URL(tab.url);
  if (!['http:', 'https:'].includes(url.protocol)) return blocked();
  document.querySelector('#site').textContent = url.hostname;
  target = { tabId: tab.id };
  pattern = url.protocol + '//' + url.hostname + '/*';
  id = 'keep-' + url.protocol.slice(0, -1) + '-' + url.hostname;
  const scripts = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
  always.checked = scripts.length > 0;
  await chrome.scripting.executeScript({ target, files: ['content.js'] });
  toggle.onclick = () => change(false);
  always.onchange = () => change(true);
  const status = await control('status');
  if (scripts[0]?.js.includes('assist.js') || (!scripts.length && status.native)) mode.value = 'assist';
  mode.onchange = () => control('status').then(render).catch(blocked);
  render(status);
}

init().catch(blocked);
