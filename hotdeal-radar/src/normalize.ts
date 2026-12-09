export type Condition = 'new' | 'refurb' | 'used' | 'unknown';
export type Origin = 'domestic' | 'import' | 'unknown';
export type Availability = 'available' | 'out_of_stock' | 'expired' | 'unknown';

export interface NormalizedTitle {
  productKey: string;
  name: string;
  merchant: string | null;
  capacity: string | null;
  condition: Condition;
  origin: Origin;
  bundleQuantity: number;
  availability: Availability;
  claimedDiscountPct: number | null;
  urgent: boolean;
}

const CONDITIONS: [RegExp, Condition][] = [
  [/리퍼|refurb/i, 'refurb'],
  [/중고|used/i, 'used'],
  [/미개봉|새상품|신품/, 'new'],
];
const ORIGINS: [RegExp, Origin][] = [
  [/직구|해외배송|관부가/, 'import'],
  [/정발|국내\s?정품/, 'domestic'],
];
// 재입고를 먼저 본다(“품절 뒤 재입고” 같은 제목은 판매 가능으로 본다).
const AVAILABILITY: [RegExp, Availability][] = [
  [/재입고/, 'available'],
  [/품절|매진|sold\s?out/i, 'out_of_stock'],
  [/종료|마감|끝났/, 'expired'],
];
const CAPACITY = /(\d+(?:\.\d+)?)\s*(tb|gb|mb|mah|ml|l|kg|g|w|인치)(?![a-z])/gi;
const BUNDLE = /(?:(?<![a-z])x\s*(\d+)(?!\d)|(\d+)\s*(?:개입|개|입|팩|롤|매|병|캔)(?![가-힣]))/i;
const NOISE =
  /타임딜|특가|핫딜|한정(?:\s*수량)?|무료\s*배송|무배|재업로드|재업|재입고|품절|매진|종료|마감|끝났\S*|리퍼|중고|미개봉|새상품|신품|직구|해외배송|관부가\S*|정발|국내\s?정품|\d+\s*%\s*(?:할인)?|할인/g;

const firstMatch = <T>(rules: [RegExp, T][], text: string, fallback: T): T =>
  rules.find(([pattern]) => pattern.test(text))?.[1] ?? fallback;

export function bundleQuantityOf(text: string): number {
  const match = BUNDLE.exec(text);
  const quantity = Number(match?.[1] ?? match?.[2] ?? 1);
  return Number.isInteger(quantity) && quantity > 0 ? quantity : 1;
}

/** 제목 하나에서 제품 식별 정보와 상태 힌트를 뽑는다. 모델명이 다르면 병합하지 않도록 이름 전체를 키에 넣는다. */
export function normalizeTitle(title: string): NormalizedTitle {
  const merchant = /^\s*\[([^\]]+)\]/.exec(title)?.[1]?.trim() ?? null;
  // 가격·배송 정보가 든 괄호와 판매처 대괄호는 제품 식별에서 뺀다.
  // 괄호 밖에 붙은 가격(“/ 5,200원”, “3380원”)도 빼야 출처마다 다른 제목 형식이 같은 제품으로 묶인다.
  const body = title
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*(?:원|무료|배송)[^)]*\)/g, ' ')
    .replace(/[\d,]*\d\s*원~?/g, ' ');
  const capacities = [...body.matchAll(CAPACITY)].map((m) => `${m[1]}${m[2]!.toLowerCase()}`);
  const bundleQuantity = bundleQuantityOf(body);
  const name = body
    .replace(CAPACITY, ' ')
    .replace(BUNDLE, ' ')
    .replace(NOISE, ' ')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const capacity = capacities.length > 0 ? capacities.join('+') : null;
  const condition = firstMatch(CONDITIONS, title, 'unknown');
  const origin = firstMatch(ORIGINS, title, 'unknown');
  const claimed = /(\d{1,2})\s*%/.exec(title)?.[1];
  return {
    productKey: [name, capacity ?? '-', condition, origin, `x${bundleQuantity}`].join('|'),
    name,
    merchant,
    capacity,
    condition,
    origin,
    bundleQuantity,
    availability: firstMatch(AVAILABILITY, title, 'unknown'),
    claimedDiscountPct: claimed ? Number(claimed) : null,
    urgent: /타임딜|한정/.test(title),
  };
}

const TRACKING_PARAM = /^(utm_\w+|fbclid|gclid|igshid|ref|ref_src|spm|mc_cid|mc_eid)$/i;

/** 추적용 파라미터만 지운다. 상품 옵션·쿠폰 파라미터는 남긴다. */
export function canonicalUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) if (TRACKING_PARAM.test(key)) url.searchParams.delete(key);
    return url.toString();
  } catch {
    return raw;
  }
}
