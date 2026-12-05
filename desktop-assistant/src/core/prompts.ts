import type { BuildOutput, PlanOutput, Project } from './types.js';

const strings = { type: 'array', items: { type: 'string' } } as const;
const strict = (properties: Record<string, object>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

export const PLAN_SCHEMA = strict({ summary: { type: 'string' }, rules: strings, outputLabels: strings });
export const BUILD_SCHEMA = strict({
  code: { type: 'string' },
  explanation: { type: 'string' },
  commands: { type: 'array', items: strict({ command: { type: 'string' }, args: strings, reason: { type: 'string' } }) },
});
export const EXPLAIN_SCHEMA = strict({ answer: { type: 'string' }, basis: strings });

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

export function validatePlan(d: unknown): PlanOutput {
  const o = d as Partial<PlanOutput>;
  if (typeof o?.summary !== 'string' || !isStrings(o.rules) || !isStrings(o.outputLabels) || o.rules.length === 0) {
    throw new Error('규칙 정리 결과의 형식이 맞지 않습니다');
  }
  return { summary: o.summary, rules: o.rules, outputLabels: o.outputLabels };
}

export function validateBuild(d: unknown): BuildOutput {
  const o = d as Partial<BuildOutput>;
  if (typeof o?.code !== 'string' || !/function\s+run\s*\(/.test(o.code)) throw new Error('만든 도구에 run 함수가 없습니다');
  const commands = Array.isArray(o.commands) ? o.commands : [];
  for (const c of commands) {
    if (typeof c?.command !== 'string' || !isStrings(c.args) || typeof c.reason !== 'string') throw new Error('제안한 명령의 형식이 맞지 않습니다');
  }
  return { code: o.code, explanation: typeof o.explanation === 'string' ? o.explanation : '', commands };
}

export interface InputSample {
  headers: string[];
  rows: Record<string, string>[];
}

const SAMPLE_ROWS = 20;

function context(p: Project): string {
  const conditions = p.conditions.length ? p.conditions.map((c, i) => `${i + 1}. ${c}`).join('\n') : '(없음)';
  return `요청: ${p.request}\n조건(사용자가 정한 순서, 뒤의 것이 앞의 것보다 우선):\n${conditions}`;
}

function planOf(p: Project): PlanOutput | undefined {
  return p.steps.find((s) => s.id === 'plan' && s.status === 'done')?.output as PlanOutput | undefined;
}

export function planPrompt(p: Project, sample: InputSample, today: string): string {
  return `[단계:plan]
당신은 업무 도구를 만드는 사람을 돕습니다. 사용자는 개발자가 아닙니다.
아래 요청과 조건을 읽고, 입력 파일의 행마다 어떤 결과를 붙일지 판정 규칙을 정하세요.
${context(p)}
오늘 날짜: ${today}
입력 파일 열: ${sample.headers.join(', ')}
입력 예시(앞 ${Math.min(SAMPLE_ROWS, sample.rows.length)}행): ${JSON.stringify(sample.rows.slice(0, SAMPLE_ROWS))}

summary 는 도구가 하는 일을 한 문장으로, rules 는 사용자가 읽고 확인할 판정 규칙(쉬운 한국어, 열 이름을 그대로 사용),
outputLabels 는 행에 붙일 결과 이름 목록입니다. 결과 이름은 사용자가 쓴 말에 맞춘 짧은 한 단어로 하고(예: 지연, 정상, 제외),
세부 구분(늦게 도착, 아직 미배송 등)은 이름을 나누지 말고 이유에 적게 하세요.${labelsHint(p)}
사용자가 조건으로 말하지 않은 행을 임의로 빼지 말고, 애매하면 규칙에 그 판단을 적으세요.
JSON 객체 하나로만 답하세요.`;
}

/** 조건을 바꿔 다시 만들 때 결과 이름이 바뀌면 사용자가 헷갈리므로 이전 이름을 이어 쓰게 한다. */
function labelsHint(p: Project): string {
  const prev = p.steps.find((s) => s.id === 'plan')?.output as PlanOutput | undefined;
  return prev?.outputLabels?.length ? `\n이전에 정한 결과 이름: ${prev.outputLabels.join(', ')}. 조건 때문에 꼭 필요한 이름만 더하고 나머지는 그대로 쓰세요.` : '';
}

export function buildPrompt(p: Project, sample: InputSample, today: string): string {
  const plan = planOf(p);
  return `[단계:build]
정한 판정 규칙대로 동작하는 JavaScript 함수를 작성하세요.
${context(p)}
도구 설명: ${plan?.summary ?? ''}
판정 규칙:
${(plan?.rules ?? []).map((r) => `- ${r}`).join('\n')}
결과 이름: ${(plan?.outputLabels ?? []).join(', ')}
오늘 날짜: ${today}
입력 파일 열: ${sample.headers.join(', ')}
입력 예시: ${JSON.stringify(sample.rows.slice(0, SAMPLE_ROWS))}

code 에는 다음 모양의 함수 하나만 넣으세요.
function run(rows, options) { return rows.map((row) => ({ row, label: '결과 이름', reason: '이유' })); }
- rows 는 입력 파일의 행 목록이고, 각 행은 { 열 이름: 문자열 값 } 입니다. 값은 비어 있을 수 있습니다.
- options.today 는 오늘 날짜(YYYY-MM-DD)입니다.
- 모든 행을 결과에 넣고, 제외한 행도 label 을 '제외'로 해서 넣으세요.
- reason 은 어떤 값 때문에 그렇게 판정했는지 사용자가 읽을 쉬운 한국어 한 문장입니다.
- import, require, 파일·네트워크 접근은 쓸 수 없습니다. 계산만 하세요.
explanation 은 도구가 어떻게 판정하는지 사용자에게 보여 줄 짧은 설명입니다.
commands 는 꼭 필요한 명령이 있을 때만 넣고(사용자가 하나씩 승인합니다), 보통은 빈 목록입니다.
JSON 객체 하나로만 답하세요.`;
}

const STEP_NAMES: Record<string, string> = { plan: '규칙 정리', build: '도구 만들기', preview: '미리보기' };
const STATUS_NAMES: Record<string, string> = { pending: '대기', running: '진행 중', done: '완료', failed: '실패' };
const LOG_LINES = 40;

export function explainPrompt(p: Project, question: string): string {
  const plan = planOf(p);
  const steps = p.steps.map((s) => `- ${STEP_NAMES[s.id]}: ${STATUS_NAMES[s.status]}${s.provider ? ` (${s.provider.provider})` : ''}`).join('\n');
  const run = p.runs.at(-1);
  const preview = run
    ? `${Object.entries(run.counts).map(([k, v]) => `${k} ${v}건`).join(', ')}\n${run.rows.slice(0, 10).map((r) => `  ${JSON.stringify(r.row)} → ${r.label}: ${r.reason}`).join('\n')}`
    : '(아직 없음)';
  const log = p.log.slice(-LOG_LINES).map((l) => `#${l.id} ${l.at} ${l.text}`).join('\n');
  return `[단계:explain]
사용자가 작업 중에 질문했습니다. 아래 작업 기록만 근거로, 개발 용어 없이 쉬운 한국어로 답하세요.
기록에 없는 내용은 추측하지 말고 모른다고 답하세요.
${context(p)}
정한 규칙:
${(plan?.rules ?? ['(아직 정하지 않음)']).map((r) => `- ${r}`).join('\n')}
단계 상태:
${steps}
최근 미리보기: ${preview}
작업 기록:
${log}

질문: ${question}
answer 에 답을, basis 에 근거로 쓴 작업 기록 번호(#숫자)나 규칙 문장을 넣어 JSON 객체 하나로만 답하세요.`;
}
