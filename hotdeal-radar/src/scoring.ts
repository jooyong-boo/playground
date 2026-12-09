import type { Config } from './config.js';
import type { Availability } from './normalize.js';

export const RULES_VERSION = 'rules-2026-12-09';

export type Track = 'price' | 'discovery';
export type Decision = 'send' | 'candidate' | 'rejected';
export type NotifyReason = 'new' | 'price_drop' | 'restock';
export type EvidenceLevel = 'merchant' | 'tracker' | 'community' | 'title';
export type MerchantTrust = 'official' | 'known' | 'unknown';

export interface PriceSignals {
  dropVsMinPct: number | null;
  dropVsMedianPct: number | null;
  evidence: EvidenceLevel;
  /** 0~1, 사용자 선호 카테고리에 가까울수록 1 */
  categoryFit: number;
  independentReviews: number;
  merchantTrust: MerchantTrust;
  urgent: boolean;
}

export interface DiscoverySignals {
  differentiation: number;
  problemSolving: number;
  value: number;
  independentReviews: number;
  merchantTrust: MerchantTrust;
}

export interface CandidateInput {
  notifyReason: NotifyReason | null;
  title: string;
  purchaseUrl: string | null;
  sourceUrl: string | null;
  payable: number | null;
  availability: Availability;
  fakeDiscount: boolean;
  track: Track;
  priceComparable: boolean;
  discoveryEvidence: boolean;
  price?: PriceSignals;
  discovery?: DiscoverySignals;
}

export interface ScoringConfig {
  alertMin: number;
  candidateMin: number;
  discoveryMin: number;
  realertDropPct: number;
  realertDropKrw: number;
  realertMinPct: number;
}

export const scoringConfig = (config: Config): ScoringConfig => ({
  alertMin: config.ALERT_MIN_SCORE,
  candidateMin: config.CANDIDATE_MIN_SCORE,
  discoveryMin: config.DISCOVERY_MIN_SCORE,
  realertDropPct: config.REALERT_DROP_PCT,
  realertDropKrw: config.REALERT_DROP_KRW,
  realertMinPct: config.REALERT_MIN_PCT,
});

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const EVIDENCE_POINTS: Record<EvidenceLevel, number> = { merchant: 25, tracker: 20, community: 18, title: 5 };
const TRUST_POINTS: Record<MerchantTrust, number> = { official: 10, known: 8, unknown: 3 };
const STRONG_DROP_VS_MIN = 8;
const STRONG_DROP_VS_MEDIAN = 20;
const REVIEW_SATURATION = 3;

/** 가격형 0~100: 과거가 35, 근거 25, 실용성 15, 후기 10, 판매처 10, 긴급성 5 */
export function scorePrice(s: PriceSignals): number {
  const history = Math.max(
    s.dropVsMinPct === null ? 0 : s.dropVsMinPct / STRONG_DROP_VS_MIN,
    s.dropVsMedianPct === null ? 0 : s.dropVsMedianPct / STRONG_DROP_VS_MEDIAN,
  );
  return Math.round(
    clamp01(history) * 35 +
      EVIDENCE_POINTS[s.evidence] +
      clamp01(s.categoryFit) * 15 +
      clamp01(s.independentReviews / REVIEW_SATURATION) * 10 +
      TRUST_POINTS[s.merchantTrust] +
      (s.urgent ? 5 : 0),
  );
}

/** 발견형 0~100: 차별성 30, 생활 문제 해결 25, 가격 대비 효용 20, 독립 후기 15, 판매 신뢰 10 */
export function scoreDiscovery(s: DiscoverySignals): number {
  return Math.round(
    clamp01(s.differentiation) * 30 +
      clamp01(s.problemSolving) * 25 +
      clamp01(s.value) * 20 +
      clamp01(s.independentReviews / REVIEW_SATURATION) * 15 +
      TRUST_POINTS[s.merchantTrust],
  );
}

export function decide(track: Track, score: number, cfg: ScoringConfig): Decision {
  if (track === 'discovery') return score >= cfg.discoveryMin ? 'send' : 'rejected';
  if (score >= cfg.alertMin) return 'send';
  return score >= cfg.candidateMin ? 'candidate' : 'rejected';
}

/** 점수보다 먼저 보는 탈락 사유. 빈 배열이면 통과. */
export function hardGates(input: CandidateInput): string[] {
  const reasons: string[] = [];
  if (input.notifyReason === null) reasons.push('not_new');
  if (!input.purchaseUrl) reasons.push('no_purchase_url');
  if (!input.sourceUrl) reasons.push('no_source_url');
  if (input.payable === null || input.payable <= 0) reasons.push('no_price');
  if (input.availability === 'out_of_stock') reasons.push('out_of_stock');
  if (input.availability === 'expired') reasons.push('expired');
  if (input.fakeDiscount) reasons.push('fake_discount');
  if (input.track === 'price' && !input.priceComparable) reasons.push('no_comparable_price');
  if (input.track === 'discovery' && !input.discoveryEvidence) reasons.push('no_discovery_evidence');
  return reasons;
}

export interface Evaluation {
  decision: Decision;
  score: number;
  reasons: string[];
  notes: string[];
}

export function evaluateCandidate(input: CandidateInput, cfg: ScoringConfig): Evaluation {
  const score =
    input.track === 'price'
      ? input.price ? scorePrice(input.price) : 0
      : input.discovery ? scoreDiscovery(input.discovery) : 0;
  const reviews = (input.track === 'price' ? input.price : input.discovery)?.independentReviews ?? 0;
  const notes = reviews === 0 ? ['실사용 후기 부족'] : [];
  const reasons = hardGates(input);
  if (reasons.length > 0) return { decision: 'rejected', score, reasons, notes };
  // 이미 알린 제품의 가격 하락·재입고는 처음 알릴 때 점수를 넘었으니 하드 게이트만 다시 본다.
  if (input.notifyReason === 'price_drop' || input.notifyReason === 'restock') {
    return { decision: 'send', score, reasons: [input.notifyReason], notes };
  }
  const decision = decide(input.track, score, cfg);
  return { decision, score, reasons: decision === 'send' ? [] : ['below_threshold'], notes };
}

export interface RealertInput {
  last: { payable: number; outboxId: number } | null;
  outOfStockSinceLast: boolean;
  payable: number;
  availability: Availability;
}

/** 새 글인지, 이미 알린 제품이면 다시 알릴 사유(가격 하락·재입고)가 있는지 정한다. */
export function decideNotifyReason(input: RealertInput, cfg: ScoringConfig): NotifyReason | null {
  if (input.last === null) return 'new';
  const drop = input.last.payable - input.payable;
  const dropPct = (drop / input.last.payable) * 100;
  if (dropPct >= cfg.realertDropPct || (drop >= cfg.realertDropKrw && dropPct >= cfg.realertMinPct)) return 'price_drop';
  if (input.outOfStockSinceLast && input.availability === 'available' && input.payable <= input.last.payable) {
    return 'restock';
  }
  return null;
}
