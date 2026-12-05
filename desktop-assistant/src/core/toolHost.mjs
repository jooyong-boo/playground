// AI 가 만든 도구(run 함수)를 실행하는 자식 프로세스 진입점.
// 부모가 Node 권한 모델(--permission)로 띄운다: 파일 쓰기·다른 파일 읽기·자식 프로세스·워커·네이티브 애드온이 막힌다.
// 권한 모델이 막지 않는 네트워크는 여기서 통로를 닫는다: fetch 류 전역 삭제, 내장 모듈 직접 얻기 삭제, 이후 모든 import 거부.
// ponytail: 네트워크 차단은 전역·모듈 통로를 닫는 방식이다. Node 의 --allow-net 이 Electron 에 들어오면 그걸로 바꾼다.
import fs from 'node:fs';
import { registerHooks } from 'node:module';

const toolFile = process.argv[2];
const marker = process.argv[3];
process.argv.splice(2); // 도구가 결과 표식을 알아내 결과를 위조하지 못하게 지운다
const code = fs.readFileSync(toolFile, 'utf8');
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
const write = process.stdout.write.bind(process.stdout);

registerHooks({
  resolve(specifier) {
    throw new Error(`도구에서는 다른 모듈을 불러올 수 없습니다: ${specifier}`);
  },
});
for (const k of ['fetch', 'WebSocket', 'EventSource', 'Request', 'Response', 'Headers', 'FormData']) delete globalThis[k];
delete process.getBuiltinModule;
// Electron 을 Node 로 띄우면(ELECTRON_RUN_AS_NODE) _linkedBinding 으로 셸·네트워크 바인딩에 닿을 수 있어 함께 닫는다
for (const k of ['_linkedBinding', 'binding', 'dlopen']) delete process[k];

const str = (v) => (v === undefined || v === null ? '' : String(v));
try {
  const run = new Function(`${code}\n;return typeof run === 'function' ? run : undefined;`)();
  if (!run) throw new Error('도구에 run 함수가 없습니다');
  const result = await run(input.rows, input.options);
  if (!Array.isArray(result)) throw new Error('도구가 목록을 돌려주지 않았습니다');
  const rows = result.map((r) => ({
    row: Object.fromEntries(Object.entries(r?.row ?? {}).map(([k, v]) => [str(k), str(v)])),
    label: str(r?.label),
    reason: str(r?.reason),
  }));
  write(`\n${marker}${JSON.stringify({ ok: true, rows })}\n`);
} catch (e) {
  write(`\n${marker}${JSON.stringify({ ok: false, error: str(e?.message ?? e) })}\n`);
}
