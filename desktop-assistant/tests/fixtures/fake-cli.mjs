#!/usr/bin/env node
// 테스트용 가짜 CLI. 실측(2026-12-06)한 세 CLI 의 비대화 출력 형식을 흉내 낸다.
//   codex exec --json : JSONL 이벤트, 마지막 agent_message 와 -o 파일
//   claude -p --output-format json : { type:'result', is_error, result, structured_output }
//   agy -p --output-format json : { status:'SUCCESS', response, structured_output }
//   gemini -p -o json : { response, stats } / 실패 시 { error:{ message, code } }
// 동작은 환경변수로 고른다.
//   FAKE_MODE   쉼표 목록: slow-<단계>, limit-<단계>, disconnect-<단계>
//   FAKE_LOG    호출 기록(JSONL)을 남길 파일
import fs from 'node:fs';

const [bin, ...args] = process.argv.slice(2);

// 연결 화면이 쓰는 상태 확인 명령(실측 출력 모양)
if (bin === 'codex' && args[0] === 'login' && args[1] === 'status') {
  console.log('Logged in using ChatGPT');
  process.exit(0);
}
if (bin === 'claude' && args[0] === 'auth' && args[1] === 'status') {
  console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' }));
  process.exit(0);
}
if (bin === 'agy' && args[0] === 'acp') {
  const { createInterface } = await import('node:readline');
  for await (const line of createInterface({ input: process.stdin })) {
    const msg = JSON.parse(line);
    const result = msg.method === 'session/new' ? { sessionId: 'fake' } : { protocolVersion: 1, authMethods: [] };
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
  }
  process.exit(0);
}
const modes = (process.env.FAKE_MODE ?? '').split(',').filter(Boolean);

function promptOf() {
  if (bin === 'codex') return args[args.length - 1];
  const i = args.indexOf('-p');
  return args[i + 1];
}
function argAfter(flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

const prompt = promptOf() ?? '';
const step = /\[단계:(\w+)\]/.exec(prompt)?.[1] ?? 'unknown';
// 사용자 조건(번호 붙은 줄)에 '취소'가 있을 때만 취소 주문을 뺀다. 입력 예시의 '취소' 값과 구분한다.
const wantsCancelExcluded = /^\d+\. .*취소/m.test(prompt);
const keyVars = ['CODEX_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'];

if (process.env.FAKE_LOG) {
  fs.appendFileSync(
    process.env.FAKE_LOG,
    JSON.stringify({
      bin,
      step,
      args,
      pid: process.pid,
      keyVarsPresent: keyVars.filter((k) => process.env[k]),
      prompt,
    }) + '\n',
  );
}

function answerFor() {
  if (step === 'plan') {
    const rules = ['예정일보다 배송일이 늦거나, 배송 전인데 예정일이 지났으면 지연'];
    if (wantsCancelExcluded) rules.push('상태가 취소인 주문은 제외');
    return { summary: '주문 파일에서 지연 주문을 찾는 도구', rules, outputLabels: ['지연', '정상', '제외'] };
  }
  if (step === 'build') {
    const excludeCancelled = wantsCancelExcluded;
    const code = `function run(rows, options) {
  const today = options.today;
  return rows.map((row) => {
    ${excludeCancelled ? "if (row['상태'] === '취소') return { row, label: '제외', reason: '취소 주문이라 제외했습니다' };" : ''}
    const due = row['예정일'];
    const shipped = row['배송일'];
    if (shipped && shipped > due) return { row, label: '지연', reason: '배송일 ' + shipped + '이 예정일 ' + due + '보다 늦습니다' };
    if (!shipped && due < today) return { row, label: '지연', reason: '아직 배송 전인데 예정일 ' + due + '이 지났습니다' };
    return { row, label: '정상', reason: '예정일 안에 처리됐습니다' };
  });
}`;
    return { code, explanation: '예정일과 배송일을 비교합니다', commands: [] };
  }
  if (step === 'explain') {
    const logLines = prompt.split('\n').filter((l) => l.startsWith('#'));
    return { answer: `기록 ${logLines.length}줄을 보고 답합니다: ${logLines.at(-1) ?? '기록 없음'}`, basis: logLines.slice(-3) };
  }
  return { ok: true };
}

const limitMsg = {
  codex: "You've hit your usage limit. Upgrade to Pro or try again later.",
  claude: 'Claude AI usage limit reached|1767225600',
  agy: 'RESOURCE_EXHAUSTED: You have exhausted your capacity on this model. Your quota will reset after 2h.',
  gemini: '[API Error: You exceeded your current quota. RESOURCE_EXHAUSTED (status 429)]',
};
const disconnectMsg = {
  codex: 'stream disconnected before completion: error sending request',
  claude: 'API Error: Connection error. (ECONNRESET)',
  agy: 'failed to connect: dial tcp: lookup api: no such host',
  gemini: 'request to https://generativelanguage.googleapis.com failed, reason: getaddrinfo ENOTFOUND',
};

function fail(message) {
  if (bin === 'codex') {
    console.log(JSON.stringify({ type: 'thread.started', thread_id: 't' }));
    console.log(JSON.stringify({ type: 'error', message }));
    console.log(JSON.stringify({ type: 'turn.failed', error: { message } }));
  } else if (bin === 'claude') {
    console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: message, api_error_status: message.includes('limit') ? 429 : null }));
  } else if (bin === 'gemini') {
    console.log(JSON.stringify({ error: { type: 'Error', message, code: 1 } }));
  } else {
    process.stderr.write(message + '\n');
  }
  process.exit(1);
}

function succeed(data) {
  const text = JSON.stringify(data);
  if (bin === 'codex') {
    const out = argAfter('-o');
    if (out) fs.writeFileSync(out, text);
    console.log(JSON.stringify({ type: 'thread.started', thread_id: 't' }));
    console.log(JSON.stringify({ type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text } }));
    console.log(JSON.stringify({ type: 'turn.completed', usage: {} }));
  } else if (bin === 'claude') {
    console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text, structured_output: data }));
  } else if (bin === 'agy') {
    console.log(JSON.stringify({ status: 'SUCCESS', response: text, structured_output: data, num_turns: 1 }));
  } else {
    console.log(JSON.stringify({ response: '```json\n' + text + '\n```', stats: {} }));
  }
  process.exit(0);
}

if (modes.includes(`limit-${step}`)) fail(limitMsg[bin]);
if (modes.includes(`disconnect-${step}`)) fail(disconnectMsg[bin]);
if (modes.includes(`slow-${step}`)) {
  setTimeout(() => succeed(answerFor()), 60_000);
} else {
  succeed(answerFor());
}
