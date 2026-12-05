export interface Table {
  headers: string[];
  rows: Record<string, string>[];
}

/** UTF-8(BOM 포함)을 먼저 시도하고, 아니면 한국어 엑셀 기본값인 CP949 로 읽는다. */
export function decodeText(buf: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(buf);
  } catch {
    return new TextDecoder('euc-kr').decode(buf);
  }
}

/** RFC 4180 CSV. 따옴표 안의 쉼표·줄바꿈·"" 이스케이프를 지원한다. */
export function parseCsv(text: string): Table {
  const records: string[][] = [];
  let field = '';
  let record: string[] = [];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      record.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      record.push(field);
      records.push(record);
      record = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || record.length) {
    record.push(field);
    records.push(record);
  }
  const nonEmpty = records.filter((r) => r.some((v) => v.trim() !== ''));
  const [headerRow = [], ...body] = nonEmpty;
  const headers = headerRow.map((h) => h.trim());
  if (new Set(headers).size !== headers.length) throw new Error('첫 줄(열 이름)에 같은 이름이 두 번 있습니다');
  return { headers, rows: body.map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? '']))) };
}

const needsQuote = /[",\r\n]/;
const cell = (v: string) => (needsQuote.test(v) ? `"${v.replaceAll('"', '""')}"` : v);

export function toCsv(headers: string[], rows: Record<string, string>[]): string {
  return [headers, ...rows.map((r) => headers.map((h) => r[h] ?? ''))].map((r) => r.map(cell).join(',')).join('\n') + '\n';
}
