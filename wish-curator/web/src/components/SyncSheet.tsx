import { Bell, Check, ChevronDown, Copy, Download, PlusSquare, Share, Smartphone, X } from "lucide-react";
import { useEffect, useState } from "react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

interface SyncSheetProps {
  open: boolean;
  onClose: () => void;
  apiBaseUrl: string;
}

export function isStandaloneMode(): boolean {
  if (typeof window === "undefined") return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  const mq = typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches;
  return Boolean(nav.standalone || mq);
}

export function isIOSDevice(): boolean {
  if (typeof window === "undefined") return false;
  return /iPhone|iPad|iPod/i.test(window.navigator.userAgent);
}

export function SyncSheet({ open, onClose, apiBaseUrl }: SyncSheetProps) {
  const [pushStatus, setPushStatus] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [installDone, setInstallDone] = useState(false);

  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", handler);
    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, []);

  if (!open) return null;

  const standalone = isStandaloneMode();
  const ios = isIOSDevice();
  const syncEndpoint = `${apiBaseUrl}/api/sync`;

  async function handleAndroidInstall() {
    if (!deferredPrompt) return;
    await deferredPrompt.prompt();
    const choice = await deferredPrompt.userChoice;
    if (choice.outcome === "accepted") {
      setInstallDone(true);
      setDeferredPrompt(null);
    }
  }

  async function handleEnablePush() {
    if (typeof window === "undefined" || !("Notification" in window) || !("serviceWorker" in navigator)) {
      setPushStatus("지금 열려 있는 브라우저에서는 알림을 켤 수 없어요. 아래 안내대로 홈 화면에 추가한 뒤 아이콘으로 열어주세요.");
      return;
    }
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        setPushStatus("알림이 꺼져 있어요. 휴대폰 설정에서 추천장인 알림을 허용해 주세요.");
        return;
      }
      setPushStatus("알림이 켜졌어요! 새 카테고리 분석이 끝나면 휴대폰으로 바로 알려드릴게요.");
    } catch {
      setPushStatus("알림 설정 중 문제가 생겼어요. 잠시 후 다시 시도해 주세요.");
    }
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(syncEndpoint);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label="앱 설치 및 알림 안내"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-head">
          <h2 className="card-title" style={{ margin: 0 }}>
            앱처럼 쓰기 · 알림 설정
          </h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="닫기">
            <X size={16} />
          </button>
        </div>

        <div className="section-stack">
          {/* 1. 일반인 친화적 홈 화면 추가 시각 가이드 */}
          <section className="card">
            <div className="wish-card-head">
              <h3 className="card-title" style={{ margin: 0 }}>
                1. 홈 화면에 앱처럼 추가하기 (10초)
              </h3>
              {standalone && <span className="badge badge-purchased">설치됨</span>}
            </div>
            <p className="report-lead" style={{ marginTop: 6, marginBottom: 12 }}>
              앱스토어 다운로드 없이 홈 화면에 아이콘을 놓아두면, 일반 앱처럼 바로 열고 새 리포트 알림도 받을 수 있어요.
            </p>

            {deferredPrompt && !installDone ? (
              <button
                type="button"
                className="btn-primary"
                onClick={handleAndroidInstall}
                style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
              >
                <Download size={16} />
                바로 홈 화면에 추가하기
              </button>
            ) : installDone ? (
              <p className="wish-meta" style={{ color: "var(--ok)", fontWeight: 700 }}>
                홈 화면에 추천장인 아이콘이 추가되었어요!
              </p>
            ) : (
              <ol className="guide-steps">
                <li className="guide-step">
                  <span className="guide-icon" aria-hidden="true">
                    <Share size={16} />
                  </span>
                  <div>
                    <strong>1단계 · 아래 공유 버튼 누르기</strong>
                    <p>{ios ? "Safari 화면 맨 아래 가운데의 네모 위 화살표(↑) 버튼을 눌러주세요." : "아이폰 Safari 하단의 공유(↑) 또는 안드로이드 Chrome 우측 상단 메뉴(⋮)를 눌러주세요."}</p>
                  </div>
                </li>
                <li className="guide-step">
                  <span className="guide-icon" aria-hidden="true">
                    <PlusSquare size={16} />
                  </span>
                  <div>
                    <strong>2단계 · ‘홈 화면에 추가’ 선택</strong>
                    <p>메뉴를 살짝 아래로 내려 ‘홈 화면에 추가’를 누르고 우측 상단 ‘추가’를 눌러주세요.</p>
                  </div>
                </li>
                <li className="guide-step">
                  <span className="guide-icon" aria-hidden="true">
                    <Smartphone size={16} />
                  </span>
                  <div>
                    <strong>3단계 · 홈 화면 아이콘으로 열기</strong>
                    <p>바탕화면에 생긴 ‘추천장인’ 아이콘으로 열면 전체 화면 앱처럼 바로 쓸 수 있어요.</p>
                  </div>
                </li>
              </ol>
            )}
          </section>

          {/* 2. 알림 켜기 */}
          <section className="card">
            <h3 className="card-title">2. 새 리포트 도착 알림 받기</h3>
            <p className="report-lead" style={{ marginBottom: 12 }}>
              사고 싶은 카테고리의 분석이 끝나거나 주간 시세가 업데이트되면 휴대폰 잠금화면으로 바로 알려드려요.
            </p>
            <button
              type="button"
              className="btn-primary"
              onClick={handleEnablePush}
              style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
            >
              <Bell size={16} />
              푸시 알림 켜기
            </button>
            {pushStatus && (
              <p className="wish-meta" style={{ marginTop: 10 }}>
                {pushStatus}
              </p>
            )}
          </section>

          {/* 3. 파워유저용 고급 설정 (기본 접힘) */}
          <details className="card advanced-box">
            <summary className="advanced-summary">
              <span>아이폰 미리알림 · iOS 단축어 자동 연동 (고급)</span>
              <ChevronDown size={16} />
            </summary>
            <div style={{ marginTop: 12 }}>
              <ol className="plain-list" style={{ fontSize: "0.84rem", color: "var(--ink-secondary)" }}>
                <li>Apple 미리알림에 <strong>사고싶은것</strong> 리스트를 만들고 홈 화면 위젯에 배치</li>
                <li>단축어 앱 → 자동화(매일 22:00 또는 충전 시, 즉시 실행) 생성</li>
                <li><code>미리알림 찾기</code>(미완료 항목) → 아래 주소로 <code>POST</code></li>
              </ol>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10 }}>
                <code className="code-box" style={{ flex: 1 }}>
                  POST {syncEndpoint}
                </code>
                <button type="button" className="icon-btn" onClick={handleCopy}>
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                  {copied ? "복사됨" : "복사"}
                </button>
              </div>
            </div>
          </details>
        </div>
      </div>
    </div>
  );
}
