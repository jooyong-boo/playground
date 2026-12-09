import { describe, expect, it } from 'vitest';
import { comparePriceHistory, computePrice, parsePriceText } from '../src/price.js';

describe('가격 계산', () => {
  it(`[task:hotdeal-radar-phase1:T-12] 결제액은 판매가-즉시할인+배송비+확정세금이고 적립은 체감가로 따로 낸다`, () => {
    const result = computePrice({
      listPrice: 10_000,
      instantDiscount: 1_000,
      shipping: 3_000,
      tax: 0,
      cashback: 500,
      bundleQuantity: 3,
    });
    expect(result).toEqual({ payable: 12_000, effective: 11_500, unitPrice: 4_000, bundleQuantity: 3, complete: true });
  });

  it(`[task:hotdeal-radar-phase1:T-12] 단위가격은 원 단위 정수로 반올림하고 묶음 총량을 함께 낸다`, () => {
    const result = computePrice({ listPrice: 10_001, instantDiscount: 0, shipping: 0, tax: 0, cashback: 0, bundleQuantity: 3 });
    expect(result.unitPrice).toBe(3_334);
    expect(result.bundleQuantity).toBe(3);
    expect(Number.isInteger(result.payable)).toBe(true);
  });

  it(`[task:hotdeal-radar-phase1:T-12] 가격 문구에서 판매가·배송비·적립을 따로 읽는다`, () => {
    expect(parsePriceText('[쿠팡] 휴지 30롤 (12,900원/배송비 3,000원/적립 1,000원)', 'unknown')).toMatchObject({
      listPrice: 12_900,
      shipping: 3_000,
      cashback: 1_000,
      tax: 0,
    });
    expect(parsePriceText('(89,000원/무료)', 'unknown')).toMatchObject({ listPrice: 89_000, shipping: 0 });
    expect(parsePriceText('가격 정보 없음', 'unknown')).toBeNull();
    expect(parsePriceText('[쿠팡] 마우스 (카드 3,000원 할인/89,000원/무료)', 'unknown')).toMatchObject({ listPrice: 89_000 });
    expect(parsePriceText('[쿠팡] 마우스 (5,000원 쿠폰/89,000원/무료)', 'unknown')).toMatchObject({ listPrice: 89_000 });
  });
});

describe('과거 가격 비교', () => {
  it(`[task:hotdeal-radar-phase1:T-13] 배송비·세금이 미확인이면 할인율을 계산하지 않고 미확인으로 표시한다`, () => {
    const parsed = parsePriceText('[아마존] 직구 SSD 1TB (99,000원)', 'import')!;
    expect(parsed.shipping).toBeNull();
    expect(parsed.tax).toBeNull();
    const price = computePrice(parsed);
    expect(price.complete).toBe(false);
    const comparison = comparePriceHistory(price, [120_000, 110_000, 115_000]);
    expect(comparison.dropVsMinPct).toBeNull();
    expect(comparison.label).toContain('미확인');
  });

  it(`[task:hotdeal-radar-phase1:T-13] 비교 이력이 없으면 미확인, 표본이 적으면 '확인된 가격 중 최저'로만 표기한다`, () => {
    const price = computePrice({ listPrice: 90_000, instantDiscount: 0, shipping: 0, tax: 0, cashback: 0, bundleQuantity: 1 });
    const none = comparePriceHistory(price, []);
    expect(none.dropVsMinPct).toBeNull();
    expect(none.label).toContain('미확인');

    const few = comparePriceHistory(price, [100_000, 110_000]);
    expect(few.dropVsMinPct).toBe(10);
    expect(few.label).toContain('확인된 가격 중 최저');
    expect(few.label).toContain('2건');

    const many = comparePriceHistory(price, [100_000, 110_000, 120_000]);
    expect(many.label).not.toContain('확인된 가격 중 최저');
    expect(many.median).toBe(110_000);
  });
});
