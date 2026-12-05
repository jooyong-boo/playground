import type { ChatMessage, PlanOutput, Project, ProviderChoice, ProviderId, RunRecord } from '../core/types.js';

type Result<T> = { ok: true; data: T } | { ok: false; error: string };
interface Api {
  call<T = unknown>(channel: string, ...args: unknown[]): Promise<Result<T>>;
  on(event: string, cb: (payload: unknown) => void): () => void;
}
declare global {
  interface Window {
    api: Api;
  }
}

interface ProviderStatus {
  provider: ProviderId;
  labels: { name: string; account: string; apiKey: string };
  account: { cli: string; installed: boolean; status: { loggedIn: boolean; method: string; detail?: string } | null };
  apiKey: { cli: string; installed: boolean; saved: boolean };
}
interface ChangeSet {
  id: string;
  label: string;
  at: string;
  files: { rel: string }[];
  tree: boolean;
}
interface PendingCommand {
  id: string;
  command: string;
  args: string[];
  reason: string;
  state: string;
}

const api = window.api;
const $ = (id: string) => document.getElementById(id)!;

type Child = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k in el && typeof v !== 'string') (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

function toast(text: string, kind: 'ok' | 'error' = 'ok'): void {
  const t = $('toast');
  t.textContent = text;
  t.className = `toast ${kind}`;
  t.hidden = false;
  window.setTimeout(() => (t.hidden = true), kind === 'error' ? 8000 : 3500);
}

async function call<T>(channel: string, ...args: unknown[]): Promise<T | undefined> {
  const r = await api.call<T>(channel, ...args);
  if (!r.ok) {
    toast(r.error, 'error');
    return undefined;
  }
  return r.data;
}

/** 버튼을 누르는 동안 막고 글자를 바꾼다 */
async function busy<T>(btn: HTMLButtonElement, label: string, fn: () => Promise<T>): Promise<T> {
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = label;
  try {
    return await fn();
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
}

const STATUS_TEXT: Record<Project['status'], string> = {
  idle: '준비',
  running: '진행 중',
  stopped: '멈춤',
  needs_provider_choice: 'AI 선택 필요',
  failed: '문제 있음',
  done: '완료',
};
const STEP_TEXT = { plan: '규칙 정리', build: '도구 만들기', preview: '미리보기' } as const;
const STEP_STATUS = { pending: '대기', running: '진행 중', done: '완료', failed: '실패' } as const;
const PROVIDER_NAMES: Record<ProviderId, string> = { codex: 'Codex', claude: 'Claude Code', gemini: 'Gemini' };
const CHOICES: { value: string; label: string; choice: ProviderChoice }[] = (['claude', 'codex', 'gemini'] as ProviderId[]).flatMap((p) => [
  { value: `${p}:account`, label: `${PROVIDER_NAMES[p]} · 계정 로그인`, choice: { provider: p, auth: 'account' as const } },
  { value: `${p}:apiKey`, label: `${PROVIDER_NAMES[p]} · API 키`, choice: { provider: p, auth: 'apiKey' as const } },
]);
const choiceLabel = (c: ProviderChoice) => CHOICES.find((x) => x.choice.provider === c.provider && x.choice.auth === c.auth)?.label ?? '';
const choiceSelect = (selected?: ProviderChoice) =>
  h('select', { class: 'input', 'aria-label': 'AI 연결 고르기' }, ...CHOICES.map((c) => h('option', { value: c.value, selected: selected && choiceLabel(selected) === c.label }, c.label)));
const readChoice = (sel: HTMLSelectElement): ProviderChoice => CHOICES.find((c) => c.value === sel.value)!.choice;
const time = (iso: string) => new Date(iso).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const base = (p: string) => p.split(/[\\/]/).at(-1) ?? p;

let current: Project | null = null;
let filter: string | null = null;

// ───────── 사이드바 ─────────
async function refreshList(): Promise<void> {
  // 저장보다 알림이 먼저 오므로 지금 연 프로젝트는 화면이 가진 최신 상태로 보여 준다
  const list = ((await call<Project[]>('projects:list')) ?? []).map((p) => (p.id === current?.id ? current : p));
  const ul = $('project-list');
  ul.replaceChildren(
    ...list.map((p) =>
      h(
        'li',
        {},
        h(
          'button',
          { type: 'button', class: `project-item${current?.id === p.id ? ' active' : ''}`, onclick: () => openProject(p.id) },
          h('span', { class: 'project-name' }, p.name),
          h('span', { class: `pill ${p.status}` }, STATUS_TEXT[p.status]),
        ),
      ),
    ),
  );
  if (!list.length) ul.append(h('li', { class: 'muted small' }, '아직 만든 도구가 없습니다'));
}

/** 다시 그려도 입력 중인 글과 포커스는 남긴다 */
function show(...all: (Node | null)[]): void {
  const nodes = all.filter((n): n is Node => n !== null);
  const v = $('view');
  const kept = new Map<string, string>();
  v.querySelectorAll<HTMLInputElement>('[data-keep]').forEach((el) => kept.set(el.dataset.keep!, el.value));
  const focused = (document.activeElement as HTMLElement | null)?.dataset?.keep;
  const sameView = v.dataset.view === (nodes[0] as HTMLElement | undefined)?.dataset?.view;
  v.replaceChildren(...nodes);
  v.dataset.view = (nodes[0] as HTMLElement | undefined)?.dataset?.view ?? '';
  if (!sameView) return v.focus();
  v.querySelectorAll<HTMLInputElement>('[data-keep]').forEach((el) => {
    const val = kept.get(el.dataset.keep!);
    if (val !== undefined) el.value = val;
    if (el.dataset.keep === focused) el.focus();
  });
}

// ───────── AI 연결 ─────────
async function renderConnect(): Promise<void> {
  current = null;
  void refreshList();
  const logBox = h('pre', { class: 'install-log', 'aria-live': 'polite', hidden: true });
  const grid = h('div', { class: 'provider-grid' }, h('p', { class: 'muted' }, '연결 상태를 확인하는 중…'));
  show(
    h('header', { class: 'view-head' }, h('p', { class: 'eyebrow' }, 'AI 연결'), h('h1', {}, '어떤 AI 와 일할까요?'),
      h('p', { class: 'lede' }, '이미 쓰는 계정으로 로그인하거나, API 키를 넣으세요. API 키는 이 컴퓨터의 보안 저장소(macOS 키체인 · Windows 자격 증명 관리자)에만 보관합니다.')),
    grid,
    logBox,
  );
  const off = api.on('install:log', (line) => {
    logBox.hidden = false;
    logBox.textContent = (logBox.textContent + String(line)).slice(-4000);
  });
  const statuses = (await call<ProviderStatus[]>('providers:status')) ?? [];
  grid.replaceChildren(...statuses.map((s) => providerCard(s, () => renderConnect().finally(off))));
}

function providerCard(s: ProviderStatus, rerender: () => void): HTMLElement {
  const acc = s.account;
  const accState = !acc.installed ? '프로그램 설치 필요' : acc.status?.loggedIn ? `연결됨 · ${acc.status.method}` : (acc.status?.method ?? '로그인 안 됨');
  const keyInput = h('input', { class: 'input', type: 'password', placeholder: s.labels.apiKey, autocomplete: 'off', 'aria-label': s.labels.apiKey });
  const testBtn = (choice: ProviderChoice) => {
    const b = h('button', { type: 'button', class: 'btn ghost' }, '연결 확인');
    b.addEventListener('click', () =>
      busy(b, '확인 중…', async () => {
        const r = await call<{ label: string }>('providers:test', choice);
        if (r) toast(`${r.label}(으)로 실제 응답을 받았습니다`);
      }),
    );
    return b;
  };
  const action = (label: string, busyLabel: string, fn: () => Promise<unknown>) => {
    const b = h('button', { type: 'button', class: 'btn' }, label);
    b.addEventListener('click', () => busy(b, busyLabel, async () => ((await fn()) !== undefined ? rerender() : undefined)));
    return b;
  };
  return h(
    'section',
    { class: 'card provider', 'aria-label': s.labels.name },
    h('h2', {}, s.labels.name),
    h(
      'div',
      { class: 'conn-row' },
      h('div', {}, h('strong', {}, s.labels.account), h('p', { class: `state ${acc.status?.loggedIn ? 'good' : ''}` }, accState)),
      h(
        'div',
        { class: 'row-actions' },
        !acc.installed && action('설치', '설치 중…', () => call('providers:install', acc.cli)),
        acc.installed && !acc.status?.loggedIn && action('브라우저로 로그인', '브라우저에서 로그인하세요…', () => call('providers:login', s.provider)),
        acc.installed && acc.status?.loggedIn && testBtn({ provider: s.provider, auth: 'account' }),
      ),
    ),
    h(
      'div',
      { class: 'conn-row' },
      h('div', {}, h('strong', {}, s.labels.apiKey), h('p', { class: `state ${s.apiKey.saved ? 'good' : ''}` }, s.apiKey.saved ? '보안 저장소에 저장됨' : '저장된 키 없음')),
      h(
        'div',
        { class: 'row-actions' },
        !s.apiKey.installed && action('설치', '설치 중…', () => call('providers:install', s.apiKey.cli)),
        s.apiKey.installed && !s.apiKey.saved && keyInput,
        s.apiKey.installed && !s.apiKey.saved && action('저장', '저장 중…', () => call('providers:saveKey', s.provider, keyInput.value)),
        s.apiKey.saved && testBtn({ provider: s.provider, auth: 'apiKey' }),
        s.apiKey.saved && action('키 지우기', '지우는 중…', () => call('providers:deleteKey', s.provider)),
      ),
    ),
  );
}

// ───────── 새 프로젝트 ─────────
async function renderNew(): Promise<void> {
  current = null;
  void refreshList();
  const examples = (await call<string[]>('app:examples')) ?? [];
  const defaultDir = (await call<string>('app:defaultWorkspace')) ?? '';
  const name = h('input', { class: 'input', id: 'np-name', value: '지연 주문 찾기' });
  const request = h('textarea', { class: 'input', id: 'np-request', rows: 4, placeholder: '예) 주문 파일에서 배송이 늦은 주문을 찾고 왜 늦었는지 알려줘' });
  let inputFile = '';
  const fileLabel = h('span', { class: 'muted' }, '아직 고르지 않음');
  const setFile = (f: string) => {
    inputFile = f;
    fileLabel.textContent = base(f);
  };
  let folder = '';
  const folderLabel = h('span', { class: 'muted' }, '');
  const setFolder = (f: string) => {
    folder = f;
    folderLabel.textContent = f;
  };
  setFolder(`${defaultDir}/${name.value}`);
  name.addEventListener('input', () => setFolder(`${defaultDir}/${name.value.trim() || '새 도구'}`));
  const provider = choiceSelect();
  const submit = h('button', { type: 'submit', class: 'btn primary' }, '도구 만들기 시작');
  const form = h(
    'form',
    { class: 'card form' },
    h('label', { for: 'np-name' }, '이름'),
    name,
    h('label', { for: 'np-request' }, '무엇을 하고 싶나요?'),
    request,
    h('span', { class: 'label' }, '예시 파일 (CSV)'),
    h(
      'div',
      { class: 'pick' },
      fileLabel,
      h('button', { type: 'button', class: 'btn ghost', onclick: async () => { const f = await call<string | null>('dialog:pickFile'); if (f) setFile(f); } }, '파일 고르기'),
      examples[0] && h('button', { type: 'button', class: 'btn ghost', onclick: () => { setFile(examples.find((e) => e.includes('예시')) ?? examples[0]); request.value ||= '주문 파일에서 배송이 늦은 주문을 찾고 왜 늦었는지 알려줘'; } }, '예시 주문 파일 쓰기'),
    ),
    h('span', { class: 'label' }, '작업 폴더 (도구와 결과가 저장되는 곳 · AI 는 이 폴더 밖을 바꿀 수 없습니다. 내가 승인한 명령만 예외)'),
    h('div', { class: 'pick' }, folderLabel, h('button', { type: 'button', class: 'btn ghost', onclick: async () => { const f = await call<string | null>('dialog:pickFolder'); if (f) setFolder(f); } }, '폴더 바꾸기')),
    h('label', {}, '쓸 AI'),
    provider,
    submit,
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void busy(submit, '만드는 중…', async () => {
      const p = await call<Project>('projects:create', { name: name.value, request: request.value, inputFile, workspaceDir: folder, provider: readChoice(provider) });
      if (p) await openProject(p.id);
    });
  });
  show(h('header', { class: 'view-head' }, h('p', { class: 'eyebrow' }, '새 도구'), h('h1', {}, '말로 설명하면 도구를 만들어 드려요'), h('p', { class: 'lede' }, '예시 파일을 보고 규칙을 정한 뒤, 도구를 만들어 바로 미리보기로 보여 줍니다.')), form);
}

// ───────── 프로젝트 ─────────
async function openProject(id: string): Promise<void> {
  const p = await call<Project>('projects:open', id);
  if (!p) return;
  current = p;
  filter = null;
  await renderProject();
  void refreshList();
}

async function renderProject(): Promise<void> {
  const p = current;
  if (!p) return;
  const [changes, commands] = await Promise.all([call<ChangeSet[]>('session:changes', p.id), call<PendingCommand[]>('commands:list', p.id)]);
  if (current?.id !== p.id) return;
  show(
    projectHead(p),
    p.status === 'needs_provider_choice' ? limitBanner(p) : null,
    p.status === 'failed' && p.failure ? h('div', { class: 'banner warn', role: 'alert' }, `문제가 생겼습니다: ${p.failure.message}. 조건을 바꾸거나 [다시 실행]을 눌러 보세요.`) : null,
    h(
      'div',
      { class: 'project-grid' },
      h('div', { class: 'col' }, stepsCard(p), rulesCard(p), conditionCard(p), commandsCard(p, commands ?? [])),
      h('div', { class: 'col wide' }, previewCard(p)),
      h('div', { class: 'col' }, chatCard(p), changesCard(p, changes ?? []), logCard(p)),
    ),
  );
}

function projectHead(p: Project): HTMLElement {
  const running = p.status === 'running';
  return h(
    'header',
    { class: 'view-head row', 'data-view': `project:${p.id}` },
    h('div', {}, h('p', { class: 'eyebrow' }, `${choiceLabel(p.provider)} · 작업 폴더 ${p.workspaceDir}`), h('h1', {}, p.name), h('p', { class: 'lede' }, p.request)),
    h(
      'div',
      { class: 'head-actions' },
      h('span', { class: `pill big ${p.status}` }, STATUS_TEXT[p.status]),
      running && h('button', { type: 'button', class: 'btn danger', onclick: () => call('session:stop', p.id) }, '멈추기'),
      (p.status === 'stopped' || p.status === 'failed' || p.status === 'idle') && h('button', { type: 'button', class: 'btn primary', onclick: () => call('session:start', p.id) }, '다시 실행'),
      h('button', { type: 'button', class: 'btn ghost', onclick: async () => { const f = await call<string | null>('projects:export', p.id); if (f) toast('내보냈습니다 (API 키는 들어 있지 않습니다)'); } }, '내보내기'),
    ),
  );
}

function limitBanner(p: Project): HTMLElement {
  const sel = choiceSelect(p.provider);
  const why = p.failure?.kind === 'limit' ? '사용량 한도에 걸렸습니다' : '연결이 끊겼습니다';
  return h(
    'div',
    { class: 'banner', role: 'alert' },
    h('div', {}, h('strong', {}, `${why}. 끝낸 단계는 그대로 있어요.`), h('p', { class: 'small' }, `어떤 AI 로 이어서 할지 골라 주세요. (${p.failure?.message ?? ''})`)),
    h('div', { class: 'row-actions' }, sel, h('button', { type: 'button', class: 'btn primary', onclick: () => call('session:resume', p.id, readChoice(sel)) }, '이 AI 로 이어서 하기')),
  );
}

function stepsCard(p: Project): HTMLElement {
  return h(
    'section',
    { class: 'card' },
    h('h2', {}, '진행 단계'),
    h('ol', { class: 'steps' }, ...p.steps.map((s) => h('li', { class: `step ${s.status}` }, h('span', {}, STEP_TEXT[s.id]), h('small', {}, `${STEP_STATUS[s.status]}${s.provider ? ` · ${PROVIDER_NAMES[s.provider.provider]}` : ''}`)))),
  );
}

function rulesCard(p: Project): HTMLElement {
  const plan = p.steps.find((s) => s.id === 'plan')?.output as PlanOutput | undefined;
  return h(
    'section',
    { class: 'card' },
    h('h2', {}, '정한 규칙'),
    plan ? h('p', { class: 'small' }, plan.summary) : h('p', { class: 'muted small' }, '규칙을 정하는 중입니다'),
    plan && h('ul', { class: 'rules' }, ...plan.rules.map((r) => h('li', {}, r))),
  );
}

function conditionCard(p: Project): HTMLElement {
  const input = h('input', { class: 'input', placeholder: '예) 취소된 주문은 빼줘', 'aria-label': '조건 바꾸기', 'data-keep': 'condition' });
  const btn = h('button', { type: 'submit', class: 'btn' }, '반영');
  const form = h('form', { class: 'inline' }, input, btn);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void busy(btn, '반영 중…', async () => {
      if ((await call('session:changeConditions', p.id, input.value)) !== undefined) input.value = '';
    });
  });
  return h(
    'section',
    { class: 'card' },
    h('h2', {}, '조건 바꾸기'),
    h('p', { class: 'muted small' }, '실행 중에도 바꿀 수 있어요. 규칙부터 다시 만들고 미리보기에 반영합니다.'),
    form,
    p.conditions.length > 0 && h('ul', { class: 'rules' }, ...p.conditions.map((c) => h('li', {}, c))),
  );
}

function commandsCard(p: Project, commands: PendingCommand[]): HTMLElement | null {
  const open = commands.filter((c) => c.state === 'proposed');
  if (!open.length) return null;
  return h(
    'section',
    { class: 'card warn' },
    h('h2', {}, '승인이 필요한 명령'),
    h('p', { class: 'small' }, 'AI 가 실행하자고 제안한 명령입니다. 승인하기 전에는 실행하지 않고, 실행 전 작업 폴더를 백업합니다. 승인한 명령은 이 컴퓨터에서 그대로 실행되니 작업 폴더 밖도 바꿀 수 있습니다. 모르는 명령은 거절하세요.'),
    ...open.map((c) =>
      h(
        'div',
        { class: 'command' },
        h('code', {}, [c.command, ...c.args].map((a) => (/^[\\w./:=@-]+$/.test(a) ? a : JSON.stringify(a))).join(' ')),
        h('p', { class: 'small' }, c.reason),
        h('div', { class: 'row-actions' },
          h('button', { type: 'button', class: 'btn', onclick: async () => { await call('commands:approve', p.id, c.id); void renderProject(); } }, '승인하고 실행'),
          h('button', { type: 'button', class: 'btn ghost', onclick: async () => { await call('commands:reject', p.id, c.id); void renderProject(); } }, '거절')),
      ),
    ),
  );
}

function previewCard(p: Project): HTMLElement {
  const run: RunRecord | undefined = p.runs.at(-1);
  const rerun = h('button', { type: 'button', class: 'btn' }, '새 파일로 다시 실행');
  rerun.disabled = !p.toolFile;
  rerun.addEventListener('click', async () => {
    const f = await call<string | null>('dialog:pickFile');
    if (f) await busy(rerun, '실행 중…', async () => { if (await call('session:rerun', p.id, f)) toast(`${base(f)} 로 다시 실행했습니다`); });
  });
  if (!run) return h('section', { class: 'card preview' }, h('h2', {}, '미리보기'), h('p', { class: 'muted' }, '도구가 만들어지면 예시 파일로 실행한 결과가 여기에 나옵니다.'), rerun);
  const cols = Object.keys(run.rows[0]?.row ?? {}).slice(0, 4);
  const rows = filter ? run.rows.filter((r) => r.label === filter) : run.rows;
  const chip = (label: string | null, text: string) =>
    h('button', { type: 'button', class: `chip${filter === label ? ' on' : ''}`, 'aria-pressed': String(filter === label), onclick: () => { filter = label; void renderProject(); } }, text);
  return h(
    'section',
    { class: 'card preview' },
    h('div', { class: 'card-head' }, h('h2', {}, '미리보기'), h('small', { class: 'muted' }, `${base(run.inputFile)} · ${time(run.at)}`)),
    h('div', { class: 'chips' }, chip(null, `전체 ${run.rows.length}`), ...Object.entries(run.counts).map(([k, v]) => chip(k, `${k} ${v}`))),
    h(
      'div',
      { class: 'table-wrap' },
      h(
        'table',
        {},
        h('thead', {}, h('tr', {}, ...cols.map((c) => h('th', { scope: 'col' }, c)), h('th', { scope: 'col' }, '판정'), h('th', { scope: 'col' }, '이유'))),
        h('tbody', {}, ...rows.map((r) => h('tr', {}, ...cols.map((c) => h('td', {}, r.row[c] ?? '')), h('td', {}, h('span', { class: `label-tag t-${r.label}` }, r.label)), h('td', { class: 'reason' }, r.reason)))),
      ),
    ),
    h('div', { class: 'row-actions' }, rerun, h('button', { type: 'button', class: 'btn ghost', onclick: () => call('shell:showFile', run.outputFile) }, '결과 파일 보기')),
    p.runs.length > 1 && h('details', {}, h('summary', {}, `지난 실행 ${p.runs.length - 1}번`), h('ul', { class: 'small' }, ...p.runs.slice(0, -1).reverse().map((r) => h('li', {}, `${time(r.at)} · ${base(r.inputFile)} · ${Object.entries(r.counts).map(([k, v]) => `${k} ${v}`).join(', ')}`)))),
  );
}

function chatCard(p: Project): HTMLElement {
  const input = h('input', { class: 'input', placeholder: '예) 왜 A-1004 가 지연이야?', 'aria-label': '질문하기', 'data-keep': 'question' });
  const btn = h('button', { type: 'submit', class: 'btn' }, '묻기');
  const form = h('form', { class: 'inline' }, input, btn);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = input.value;
    void busy(btn, '답 기다리는 중…', async () => {
      if ((await call('session:ask', p.id, q)) !== undefined) input.value = '';
    });
  });
  const msg = (m: ChatMessage) => h('li', { class: `msg ${m.role}` }, h('p', {}, m.text), m.basis?.length ? h('small', { class: 'muted' }, `근거: ${m.basis.join(', ')}`) : null);
  return h('section', { class: 'card' }, h('h2', {}, '물어보기'), h('p', { class: 'muted small' }, '작업 기록을 근거로 답합니다. 실행은 멈추지 않아요.'), h('ul', { class: 'chat' }, ...p.chat.slice(-12).map(msg)), form);
}

function changesCard(p: Project, changes: ChangeSet[]): HTMLElement {
  return h(
    'section',
    { class: 'card' },
    h('h2', {}, '되돌리기'),
    !changes.length ? h('p', { class: 'muted small' }, '아직 바뀐 파일이 없습니다') : null,
    h(
      'ul',
      { class: 'changes' },
      ...changes.slice(0, 8).map((c) =>
        h('li', {}, h('span', {}, `${time(c.at)} · ${c.label}`), h('small', { class: 'muted' }, c.tree ? '작업 폴더 전체' : c.files.map((f) => f.rel).join(', ')),
          h('button', { type: 'button', class: 'btn ghost small', onclick: async () => { if (await call('session:restore', p.id, c.id)) { toast('바꾸기 전 상태로 되돌렸습니다'); void renderProject(); } } }, '이 변경 되돌리기')),
      ),
    ),
  );
}

function logCard(p: Project): HTMLElement {
  return h('section', { class: 'card' }, h('details', {}, h('summary', {}, `작업 기록 ${p.log.length}`), h('ol', { class: 'log' }, ...p.log.slice(-60).reverse().map((l) => h('li', {}, h('small', { class: 'muted' }, `#${l.id} ${time(l.at)}`), ` ${l.text}`)))));
}

// ───────── 시작 ─────────
document.querySelector('[data-nav="new"]')!.addEventListener('click', () => void renderNew());
document.querySelector('[data-nav="connect"]')!.addEventListener('click', () => void renderConnect());
api.on('project:changed', (payload) => {
  const p = payload as Project;
  if (current?.id === p.id) {
    current = p;
    void renderProject();
  }
  void refreshList();
});
api.on('update:ready', (version) => {
  const b = $('update-banner');
  b.hidden = false;
  b.replaceChildren(h('span', {}, `새 버전 ${String(version)} 준비됨`), h('button', { type: 'button', class: 'btn small', onclick: () => call('update:install') }, '재시작해 업데이트'));
});
void (async () => {
  $('version').textContent = `버전 ${(await call<string>('app:version')) ?? ''}`;
  const list = (await call<Project[]>('projects:list')) ?? [];
  if (list[0]) await openProject(list[0].id);
  else await renderConnect();
})();
