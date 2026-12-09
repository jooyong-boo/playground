import { bundleQuantityOf, type Origin } from './normalize.js';

export interface PriceInput {
  listPrice: number;
  instantDiscount: number;
  /** null = 미확인 */
  shipping: number | null;
  /** null = 미확인 (직구 관부가세 등) */
  tax: number | null;
  cashback: number;
  bundleQuantity: number;
}

export interface PriceResult {
  payable: number;
  /** 적립을 뺀 체감가. 결제액에서는 빼지 않는다. */
  effective: number;
  unitPrice: number;
  bundleQuantity: number;
  /** 배송비·세금까지 확정되어 같은 조건 비교가 가능한가 */
  complete: boolean;
}

const CONDITIONAL_AMOUNT =
  /(?:카드|쿠폰|할인|적립|캐시백|페이|혜택)[^/()]*?[\d,]*\d\s*원[^/()]*|[\d,]*\d\s*원\s*(?:카드|쿠폰|할인|적립|캐시백)[^/()]*/g;

const won = (text: string) => Number(text.replace(/,/g, ''));

/** 가격 문구에서 판매가·배송비·적립을 따로 읽는다. 카드·조건부 쿠폰은 적용 여부를 모르니 빼지 않는다. */
export function parsePriceText(text: string, origin: Origin): PriceInput | null {
  const shippingMatch = /배송비\s*([\d,]+)\s*원?/.exec(text);
  const cashbackMatch = /(?:적립|캐시백)\s*([\d,]+)\s*원/.exec(text);
  const rest = text
    .replace(shippingMatch?.[0] ?? '\u0000', ' ')
    .replace(cashbackMatch?.[0] ?? '\u0000', ' ')
    // 쿠폰·카드·할인 금액은 판매가가 아니다. 적용 조건을 모르니 결제액에서 빼지도 않는다.
    .replace(CONDITIONAL_AMOUNT, ' ');
  const listMatch = /([\d,]*\d)\s*원/.exec(rest);
  if (!listMatch) return null;
  const listPrice = won(listMatch[1]!);
  if (!Number.isFinite(listPrice) || listPrice <= 0) return null;
  const shipping = shippingMatch ? won(shippingMatch[1]!) : /무료|무배/.test(text) ? 0 : null;
  const tax = origin === 'import' ? (/관부가\S*\s*포함|관세\s*포함/.test(text) ? 0 : null) : 0;
  return {
    listPrice,
    instantDiscount: 0,
    shipping,
    tax,
    cashback: cashbackMatch ? won(cashbackMatch[1]!) : 0,
    bundleQuantity: bundleQuantityOf(text),
  };
}

export function computePrice(input: PriceInput): PriceResult {
  const payable = Math.round(input.listPrice - input.instantDiscount + (input.shipping ?? 0) + (input.tax ?? 0));
  return {
    payable,
    effective: payable - Math.round(input.cashback),
    unitPrice: Math.round(payable / input.bundleQuantity),
    bundleQuantity: input.bundleQuantity,
    complete: input.shipping !== null && input.tax !== null,
  };
}

export interface PriceComparison {
  n: number;
  min: number | null;
  median: number | null;
  dropVsMinPct: number | null;
  dropVsMedianPct: number | null;
  label: string;
}

const MIN_SAMPLES_FOR_RANGE = 3;
const pct = (from: number, to: number) => Math.round(((from - to) / from) * 1000) / 10;
const fmt = (n: number) => `${n.toLocaleString('ko-KR')}원`;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

/** 같은 제품·조건의 과거 결제액과 비교한다. 이력이 없거나 조건이 미확인이면 할인율을 내지 않는다. */
export function comparePriceHistory(price: PriceResult, history: number[]): PriceComparison {
  const empty = { n: history.length, min: null, median: null, dropVsMinPct: null, dropVsMedianPct: null };
  if (!price.complete) return { ...empty, label: '과거 가격 비교: 미확인 (배송비·세금 미확인)' };
  if (history.length === 0) return { ...empty, label: '과거 가격 비교: 미확인 (비교 이력 없음)' };
  const min = Math.min(...history);
  const med = median(history);
  const dropVsMinPct = pct(min, price.payable);
  const dropVsMedianPct = pct(med, price.payable);
  const sign = (value: number) => (value >= 0 ? `-${value.toFixed(1)}%` : `+${(-value).toFixed(1)}%`);
  const label =
    history.length < MIN_SAMPLES_FOR_RANGE
      ? `확인된 가격 중 최저 ${fmt(min)} 대비 ${sign(dropVsMinPct)} (표본 ${history.length}건)`
      : `최근 180일 최저 ${fmt(min)} 대비 ${sign(dropVsMinPct)}, 중앙값 ${fmt(med)} (표본 ${history.length}건)`;
  return { n: history.length, min, median: med, dropVsMinPct, dropVsMedianPct, label };
}
