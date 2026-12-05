// 렌더러에서 온 값은 신뢰하지 않고 여기서 모양을 확인한다.
import type { ProviderChoice, ProviderId } from '../core/types.js';

const MAX_TEXT = 20_000;

export function asString(v: unknown): string {
  if (typeof v !== 'string' || v.length > MAX_TEXT) throw new Error('입력 값이 올바르지 않습니다');
  return v;
}

export function asNonEmpty(v: unknown, what: string): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) throw new Error(`${what}을(를) 입력해 주세요`);
  if (s.length > MAX_TEXT) throw new Error(`${what}이(가) 너무 깁니다`);
  return s;
}

export function asProvider(v: unknown): ProviderId {
  if (v === 'codex' || v === 'claude' || v === 'gemini') return v;
  throw new Error('알 수 없는 제공자입니다');
}

export function asChoice(v: unknown): ProviderChoice {
  const o = v as Partial<ProviderChoice> | null;
  const auth = o?.auth;
  if (auth !== 'account' && auth !== 'apiKey') throw new Error('연결 방식을 골라 주세요');
  return { provider: asProvider(o?.provider), auth };
}
