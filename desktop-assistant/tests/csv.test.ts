import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeText, parseCsv, toCsv } from '../src/core/csv.js';
import { SAMPLE } from './helpers.js';

describe('CSV', () => {
  it('BOM 붙은 UTF-8 예시 파일을 읽고 따옴표 안 쉼표를 지킨다', () => {
    const t = parseCsv(decodeText(fs.readFileSync(SAMPLE)));
    expect(t.headers[0]).toBe('주문번호');
    expect(t.rows).toHaveLength(6);
    expect(t.rows[5]['상품']).toBe('볼펜, 3자루');
  });
  it('엑셀이 저장한 CP949 파일도 읽는다', () => {
    const cp949 = Uint8Array.from([0xbb, 0xf3, 0xc5, 0xc2, 0x0a, 0xc3, 0xeb, 0xbc, 0xd2, 0x0a]);
    expect(parseCsv(decodeText(cp949)).rows).toEqual([{ 상태: '취소' }]);
  });
  it('CRLF·따옴표 이스케이프를 왕복한다', () => {
    const rows = [{ a: '1', b: '말 "인용", 쉼표\n줄' }];
    const text = toCsv(['a', 'b'], rows);
    expect(parseCsv(text.replace(/\n(?=1)/, '\r\n'))).toEqual({ headers: ['a', 'b'], rows });
  });
});
