import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import {
  decide,
  decideNotifyReason,
  evaluateCandidate,
  scoringConfig,
  type CandidateInput,
} from '../src/scoring.js';
import { formatMessage } from '../src/telegram.js';
import { NOW } from './helpers.js';

// 1단계 판정 규칙(발송 80점)을 본다. 기본값은 2026-12-09 에 76 으로 낮췄다(tuning T-03).
const cfg = scoringConfig(loadConfig({ ALERT_MIN_SCORE: '80' }));

const strongDeal: CandidateInput = {
  notifyReason: 'new',
  title: '[쿠팡] 로지텍 MX Master 3S 무선 마우스',
  purchaseUrl: 'https://shop.example/p/201',
  sourceUrl: 'https://community.example/deal/201',
  payable: 79_000,
  availability: 'available',
  fakeDiscount: false,
  track: 'price',
  priceComparable: true,
  discoveryEvidence: false,
  price: {
    dropVsMinPct: 20,
    dropVsMedianPct: 30,
    evidence: 'merchant',
    categoryFit: 1,
    independentReviews: 3,
    merchantTrust: 'official',
    urgent: true,
  },
};

describe('하드 게이트', () => {
  it(`[task:hotdeal-radar-phase1:T-14] 최고점 신호여도 품절·종료·허위 할인·근거 없는 특가·링크 없는 글은 보내지 않는다`, () => {
    expect(evaluateCandidate(strongDeal, cfg).decision).toBe('send');
    const variants: [string, Partial<CandidateInput>][] = [
      ['out_of_stock', { availability: 'out_of_stock' }],
      ['expired', { availability: 'expired' }],
      ['fake_discount', { fakeDiscount: true }],
      ['no_comparable_price', { priceComparable: false }],
      ['no_purchase_url', { purchaseUrl: null }],
      ['no_source_url', { sourceUrl: null }],
      ['no_price', { payable: null }],
      ['not_new', { notifyReason: null }],
    ];
    for (const [reason, patch] of variants) {
      const result = evaluateCandidate({ ...strongDeal, ...patch }, cfg);
      expect(result.decision, reason).toBe('rejected');
      expect(result.reasons, reason).toContain(reason);
    }
  });
});

describe('점수 임계값', () => {
  it(`[task:hotdeal-radar-phase1:T-15] 가격형 80점 이상 발송, 70~79점 후보함, 발견형 85점 이상 발송`, () => {
    expect(decide('price', 80, cfg)).toBe('send');
    expect(decide('price', 79, cfg)).toBe('candidate');
    expect(decide('price', 70, cfg)).toBe('candidate');
    expect(decide('price', 69, cfg)).toBe('rejected');
    expect(decide('discovery', 85, cfg)).toBe('send');
    expect(decide('discovery', 84, cfg)).toBe('rejected');
  });

  it(`[task:hotdeal-radar-phase1:T-15] 임계값은 설정으로 바꿀 수 있다`, () => {
    const strict = scoringConfig(loadConfig({ ALERT_MIN_SCORE: '90', DISCOVERY_MIN_SCORE: '95' }));
    expect(decide('price', 85, strict)).toBe('candidate');
    expect(decide('discovery', 90, strict)).toBe('rejected');
  });

  it(`[task:hotdeal-radar-phase1:T-15] 발견형 알림은 '핫딜' 대신 '생활 편의 발견'으로 표기한다`, () => {
    const text = formatMessage({
      track: 'discovery',
      reason: 'new',
      title: '접이식 실리콘 깔때기',
      payable: 9_900,
      shipping: 0,
      purchaseUrl: 'https://shop.example/p/9',
      sourceUrl: 'https://community.example/deal/9',
      historyLabel: '과거 가격 비교: 미확인 (비교 이력 없음)',
      score: 88,
      notes: [],
      publishedAt: null,
      discoveredAt: NOW.toISOString(),
      verifiedAt: NOW.toISOString(),
    });
    expect(text).toContain('생활 편의 발견');
    expect(text).not.toContain('핫딜');
  });
});

describe('재알림', () => {
  const realert = scoringConfig(loadConfig({}));
  const last = { payable: 100_000, outboxId: 1 };

  it(`[task:hotdeal-radar-phase1:T-16] 8% 이상 또는 3만원 이상이면서 3% 이상 내려갔을 때만 가격 하락 재알림한다`, () => {
    const at = (payable: number, base = last) =>
      decideNotifyReason({ last: base, outOfStockSinceLast: false, payable, availability: 'unknown' }, realert);
    expect(at(100_000)).toBeNull();
    expect(at(93_000)).toBeNull();
    expect(at(92_000)).toBe('price_drop');
    expect(at(970_000, { payable: 1_000_000, outboxId: 1 })).toBe('price_drop');
    expect(at(980_000, { payable: 1_000_000, outboxId: 1 })).toBeNull();
    expect(at(80_000, { payable: 100_000, outboxId: 1 })).toBe('price_drop');
    expect(decideNotifyReason({ last: null, outOfStockSinceLast: false, payable: 1, availability: 'unknown' }, realert)).toBe('new');
  });

  it(`[task:hotdeal-radar-phase1:T-16] 재입고는 이전 품절 기록과 새 판매 가능 근거가 둘 다 있을 때만이다`, () => {
    const at = (outOfStockSinceLast: boolean, availability: 'available' | 'unknown') =>
      decideNotifyReason({ last, outOfStockSinceLast, payable: 100_000, availability }, realert);
    expect(at(true, 'available')).toBe('restock');
    expect(at(true, 'unknown')).toBeNull();
    expect(at(false, 'available')).toBeNull();
  });
});
