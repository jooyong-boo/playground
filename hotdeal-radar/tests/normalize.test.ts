import { describe, expect, it } from 'vitest';
import { canonicalUrl, normalizeTitle } from '../src/normalize.js';

const key = (title: string) => normalizeTitle(title).productKey;

describe('정규화', () => {
  it(`[task:hotdeal-radar-phase1:T-11] 이름이 같아도 용량·리퍼/신품·정발/직구가 다르면 productKey 가 다르다`, () => {
    const base = '[쿠팡] 삼성 990 PRO NVMe SSD 1TB (119,000원/무료)';
    expect(key(base)).not.toBe(key('[쿠팡] 삼성 990 PRO NVMe SSD 2TB (219,000원/무료)'));
    expect(key(base)).not.toBe(key('[쿠팡] 삼성 990 PRO NVMe SSD 1TB 리퍼 (99,000원/무료)'));
    expect(key('[아마존] 삼성 990 PRO NVMe SSD 1TB 직구 (99,000원/무료)')).not.toBe(
      key('[쿠팡] 삼성 990 PRO NVMe SSD 1TB 정발 (119,000원/무료)'),
    );
    expect(normalizeTitle('[쿠팡] 삼성 990 PRO NVMe SSD 1TB 리퍼 (99,000원)').condition).toBe('refurb');
    expect(normalizeTitle('[아마존] 삼성 990 PRO 1TB 직구 (99,000원)').origin).toBe('import');
  });

  it(`[task:hotdeal-radar-phase1:T-11] 판매처·가격 표기만 다른 같은 제품은 같은 productKey 가 된다`, () => {
    expect(key('[쿠팡] 삼성 990 PRO NVMe SSD 1TB (119,000원/무료)')).toBe(
      key('[11번가] 삼성 990 PRO NVMe SSD 1TB 타임딜 (115,000원/배송비 3,000원)'),
    );
  });

  it('추적 파라미터만 지우고 구매 옵션 파라미터는 남긴다', () => {
    expect(canonicalUrl('https://shop.example/p/201?itemId=7&utm_medium=x&fbclid=1#frag')).toBe(
      'https://shop.example/p/201?itemId=7',
    );
  });
});
