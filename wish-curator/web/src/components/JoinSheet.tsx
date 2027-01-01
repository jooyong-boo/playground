import { KeyRound, X } from "lucide-react";
import { useState } from "react";

export interface UserSession {
  userId: string;
  nickname: string;
  token: string;
}

interface JoinSheetProps {
  open: boolean;
  onClose: () => void;
  apiBaseUrl: string;
  reasonMessage?: string | null;
  onJoined: (session: UserSession) => void;
}

export function JoinSheet({ open, onClose, apiBaseUrl, reasonMessage, onJoined }: JoinSheetProps) {
  const [nickname, setNickname] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const nick = nickname.trim();
    const code = inviteCode.trim();
    if (!nick || !code) {
      setError("닉네임과 초대코드를 모두 입력해 주세요.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`${apiBaseUrl}/api/auth/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nickname: nick, invite_code: code }),
      });
      if (res.status === 403) {
        setError("초대코드가 맞지 않아요. 공유받은 코드를 다시 확인해 주세요.");
        return;
      }
      if (!res.ok) {
        setError("입장에 실패했어요. 잠시 후 다시 시도해 주세요.");
        return;
      }
      const data = (await res.json()) as {
        user: { id: string; nickname: string };
        token: string;
      };
      onJoined({ userId: data.user.id, nickname: data.user.nickname, token: data.token });
      setNickname("");
      setInviteCode("");
      onClose();
    } catch {
      setError("서버에 연결할 수 없어요.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label="초대코드로 입장하기"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-head">
          <h2 className="card-title" style={{ margin: 0, display: "inline-flex", alignItems: "center", gap: 6 }}>
            <KeyRound size={17} />
            초대코드로 입장하기
          </h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="닫기">
            <X size={16} />
          </button>
        </div>

        <p className="report-lead" style={{ marginBottom: 14 }}>
          {reasonMessage ||
            "회원가입 없이 닉네임과 초대코드만 입력하면 나만의 위시리스트를 바로 쓸 수 있어요. 이미 분석된 카테고리는 기다리지 않고 즉시 열립니다."}
        </p>

        <form onSubmit={handleSubmit} className="section-stack">
          <div className="field-group">
            <label htmlFor="join-nickname" className="kv-label">
              닉네임
            </label>
            <input
              id="join-nickname"
              className="text-input"
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              placeholder="닉네임 (예: 민수)"
              autoComplete="nickname"
            />
          </div>
          <div className="field-group">
            <label htmlFor="join-code" className="kv-label">
              초대코드
            </label>
            <input
              id="join-code"
              className="text-input"
              value={inviteCode}
              onChange={(e) => setInviteCode(e.target.value)}
              placeholder="공유받은 초대코드 입력"
              autoComplete="off"
            />
          </div>

          {error && (
            <p className="wish-meta" style={{ color: "var(--warn)", fontWeight: 700, margin: 0 }}>
              {error}
            </p>
          )}

          <button type="submit" className="btn-primary" disabled={submitting}>
            {submitting ? "입장 중..." : "시작하기"}
          </button>
        </form>
      </div>
    </div>
  );
}
