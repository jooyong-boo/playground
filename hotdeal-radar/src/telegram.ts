import type { NotifyReason, Track } from './scoring.js';

export type SendOutcome =
  | { kind: 'sent'; messageId: number }
  | { kind: 'dry_run' }
  | { kind: 'retry'; retryAfterMs: number; error: string }
  | { kind: 'failed'; error: string }
  /** 요청은 나갔을 수 있지만 결과를 모른다. 중복을 피하려고 다시 보내지 않는다. */
  | { kind: 'unknown'; error: string };

export interface Sender {
  send(text: string): Promise<SendOutcome>;
}

export interface MessageView {
  track: Track;
  reason: NotifyReason;
  title: string;
  payable: number;
  shipping: number | null;
  purchaseUrl: string;
  sourceUrl: string;
  historyLabel: string;
  score: number;
  notes: string[];
  publishedAt: string | null;
  discoveredAt: string;
  verifiedAt: string;
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const kstTime = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const kst = (iso: string | null) => (iso ? kstTime.format(new Date(iso)) : '미확인');

const HEADERS: Record<NotifyReason, string> = { new: '핫딜', price_drop: '가격 하락', restock: '재입고' };

/** 가격·구매 링크를 맨 위에 둔다. 외부 문자열은 모두 escape 한다. */
export function formatMessage(view: MessageView): string {
  const header = view.track === 'discovery' && view.reason === 'new' ? '생활 편의 발견' : HEADERS[view.reason];
  const shipping = view.shipping === null ? '배송비 미확인' : view.shipping === 0 ? '무료배송' : `배송비 ${view.shipping.toLocaleString('ko-KR')}원`;
  const lines = [
    `[${header}] ${view.payable.toLocaleString('ko-KR')}원 / ${shipping}`,
    `구매: ${escapeHtml(view.purchaseUrl)}`,
    `<b>${escapeHtml(view.title)}</b>`,
    `원문: ${escapeHtml(view.sourceUrl)}`,
    escapeHtml(view.historyLabel),
    `점수 ${view.score}${view.notes.length ? ` · ${view.notes.map(escapeHtml).join(' · ')}` : ''}`,
    `게시 ${kst(view.publishedAt)} · 발견 ${kst(view.discoveredAt)} · 검증 ${kst(view.verifiedAt)} (KST)`,
  ];
  return lines.join('\n');
}

export function createDryRunSender(print: (text: string) => void): Sender {
  return {
    async send(text) {
      print(text);
      return { kind: 'dry_run' };
    },
  };
}

interface TelegramReply {
  ok: boolean;
  result?: { message_id?: number };
  error_code?: number;
  description?: string;
  parameters?: { retry_after?: number };
}

export function createTelegramSender(options: {
  token: string;
  chatId: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}): Sender {
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = `https://api.telegram.org/bot${options.token}/sendMessage`;
  return {
    async send(text) {
      let response: Response;
      try {
        response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chat_id: options.chatId, text, parse_mode: 'HTML', disable_web_page_preview: true }),
          signal: AbortSignal.timeout(options.timeoutMs),
        });
      } catch (error) {
        return { kind: 'unknown', error: (error as Error).name || 'network' };
      }
      let reply: TelegramReply;
      try {
        reply = (await response.json()) as TelegramReply;
      } catch {
        return response.status >= 500
          ? { kind: 'unknown', error: `HTTP ${response.status}` }
          : { kind: 'failed', error: `HTTP ${response.status}` };
      }
      if (reply.ok && typeof reply.result?.message_id === 'number') return { kind: 'sent', messageId: reply.result.message_id };
      if (reply.error_code === 429) {
        return { kind: 'retry', retryAfterMs: (reply.parameters?.retry_after ?? 30) * 1000, error: 'HTTP 429' };
      }
      if ((reply.error_code ?? response.status) >= 500) return { kind: 'unknown', error: `HTTP ${reply.error_code}` };
      return { kind: 'failed', error: `HTTP ${reply.error_code}: ${reply.description ?? ''}` };
    },
  };
}
