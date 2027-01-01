import { LogOut, SlidersHorizontal, Smartphone, UserRound, X } from "lucide-react";
import { useEffect, useState } from "react";
import { JoinSheet, type UserSession } from "./components/JoinSheet";
import { ReportView } from "./components/ReportView";
import { isStandaloneMode, SyncSheet } from "./components/SyncSheet";
import demoHumidifier from "./data/demo-humidifier.json";
import type { CategoryMasterReport, WishItem, WishStatus } from "./types/curator";

export interface AppProps {
  initialItems?: WishItem[];
  apiBaseUrl?: string;
}

const SESSION_STORAGE_KEY = "wish_curator_session";

const DEFAULT_DEMO_ITEMS: WishItem[] = [
  {
    id: "demo-humidifier",
    external_id: "demo-1",
    raw_text: "가습기",
    normalized_category: "가습기",
    constraints: [],
    status: "active",
    last_researched_at: "2026-12-31T22:41:00Z",
    last_reminded_at: null,
    created_at: "2026-12-30T10:00:00Z",
    updated_at: "2026-12-31T22:41:00Z",
    latest_version: 1,
    latest_report: demoHumidifier as unknown as CategoryMasterReport,
  },
];

function statusBadge(item: WishItem): { label: string; className: string } {
  if (item.status === "purchased") return { label: "구매 완료", className: "badge badge-purchased" };
  if (item.status === "snoozed") return { label: "보류", className: "badge badge-snoozed" };
  if (item.latest_report) return { label: "분석 완료", className: "badge badge-ready" };
  return { label: "분석 대기", className: "badge badge-pending" };
}

function getInitialSelectedId(): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get("item");
}

function loadStoredSession(): UserSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UserSession>;
    if (parsed.userId && parsed.nickname && parsed.token) {
      return parsed as UserSession;
    }
    return null;
  } catch {
    return null;
  }
}

export function App({ initialItems, apiBaseUrl = "" }: AppProps) {
  const [session, setSession] = useState<UserSession | null>(loadStoredSession);
  const [items, setItems] = useState<WishItem[]>(initialItems ?? DEFAULT_DEMO_ITEMS);
  const [selectedId, setSelectedId] = useState<string | null>(getInitialSelectedId);
  const [statusFilter, setStatusFilter] = useState<"all" | WishStatus>("all");
  const [newCategory, setNewCategory] = useState("");
  const [syncOpen, setSyncOpen] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);
  const [installBannerDismissed, setInstallBannerDismissed] = useState(false);
  const [toast, setToast] = useState<{
    message: string;
    itemId?: string;
    prevStatus?: WishStatus;
  } | null>(null);

  useEffect(() => {
    if (initialItems) return;
    let cancelled = false;
    const headers: Record<string, string> = {};
    if (session?.token) {
      headers.Authorization = `Bearer ${session.token}`;
    }
    fetch(`${apiBaseUrl}/api/items`, { headers })
      .then((res) => (res.ok ? (res.json() as Promise<{ items?: WishItem[] }>) : null))
      .then((data) => {
        if (cancelled || !data?.items) return;
        if (session) {
          setItems(data.items);
        } else if (data.items.length > 0) {
          setItems(data.items);
        }
      })
      .catch(() => {
        // 로컬 Vite 단독 프리뷰 등 API 미연결 시 기본 데모 데이터 유지
      });
    return () => {
      cancelled = true;
    };
  }, [initialItems, apiBaseUrl, session]);

  const selectedItem = items.find((i) => i.id === selectedId) ?? null;
  const resolvedApiBase =
    apiBaseUrl || (typeof window !== "undefined" ? window.location.origin : "https://wish-curator.pages.dev");

  function handleJoined(nextSession: UserSession) {
    setSession(nextSession);
    try {
      window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(nextSession));
    } catch {
      // ignore storage errors
    }
    setToast({ message: `${nextSession.nickname}님, 환영해요!` });
  }

  function handleLogout() {
    setSession(null);
    try {
      window.localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // ignore
    }
    setSelectedId(null);
  }

  async function handleQuickAdd(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = newCategory.trim();
    if (!trimmed) return;
    setNewCategory("");

    if (session) {
      try {
        const res = await fetch(`${apiBaseUrl}/api/items`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${session.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ raw_text: trimmed }),
        });
        if (res.ok) {
          const data = (await res.json()) as { item: WishItem; cache_hit?: boolean };
          setItems((prev) => [data.item, ...prev]);
          if (data.cache_hit) {
            setToast({ message: "이미 분석된 카테고리 리포트를 바로 불러왔어요!" });
          }
          return;
        }
      } catch {
        // fallback below
      }
    }

    const now = new Date().toISOString();
    const created: WishItem = {
      id: `local-${Date.now()}`,
      external_id: null,
      raw_text: trimmed,
      normalized_category: trimmed.split(/[\s,\-/]+/)[0] || trimmed,
      constraints: [],
      status: "active",
      last_researched_at: null,
      last_reminded_at: null,
      created_at: now,
      updated_at: now,
      latest_version: 0,
      latest_report: null,
    };
    setItems((prev) => [created, ...prev]);
  }

  function syncPatch(itemId: string, patch: { status?: WishStatus; constraints?: string[] }) {
    if (!session) return;
    fetch(`${apiBaseUrl}/api/items/${encodeURIComponent(itemId)}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${session.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(patch),
    }).catch(() => {});
  }

  function handleStatusChange(itemId: string, nextStatus: WishStatus, message: string) {
    const target = items.find((i) => i.id === itemId);
    if (!target) return;
    const prevStatus = target.status;
    setItems((prev) =>
      prev.map((i) => (i.id === itemId ? { ...i, status: nextStatus, updated_at: new Date().toISOString() } : i)),
    );
    syncPatch(itemId, { status: nextStatus });
    setToast({ message, itemId, prevStatus });
  }

  function handleUndo() {
    if (!toast || !toast.itemId || !toast.prevStatus) {
      setToast(null);
      return;
    }
    const { itemId, prevStatus } = toast;
    setItems((prev) => prev.map((i) => (i.id === itemId ? { ...i, status: prevStatus } : i)));
    syncPatch(itemId, { status: prevStatus });
    setToast(null);
  }

  function handleAddConstraint(itemId: string, constraint: string) {
    const target = items.find((i) => i.id === itemId);
    if (!target || target.constraints.includes(constraint)) return;
    const nextConstraints = [...target.constraints, constraint];
    setItems((prev) => prev.map((i) => (i.id === itemId ? { ...i, constraints: nextConstraints } : i)));
    syncPatch(itemId, { constraints: nextConstraints });
  }

  const visibleItems = items.filter((item) =>
    statusFilter === "all" ? item.status !== "archived" : item.status === statusFilter,
  );

  return (
    <div className="app-shell">
      {selectedItem ? (
        <ReportView
          item={selectedItem}
          onBack={() => setSelectedId(null)}
          onStatusChange={handleStatusChange}
          onAddConstraint={handleAddConstraint}
        />
      ) : (
        <>
          <header className="topbar">
            <div className="brand">
              <h1 className="brand-title">추천장인</h1>
              <span className="brand-tag">WISH CURATOR</span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              {session ? (
                <button type="button" className="icon-btn" onClick={handleLogout} title="로그아웃">
                  <UserRound size={14} />
                  {session.nickname}
                  <LogOut size={13} />
                </button>
              ) : (
                <button type="button" className="icon-btn" onClick={() => setJoinOpen(true)}>
                  <UserRound size={14} />
                  입장
                </button>
              )}
              <button type="button" className="icon-btn" onClick={() => setSyncOpen(true)}>
                <SlidersHorizontal size={15} />
                앱 설치 · 연동
              </button>
            </div>
          </header>

          <main className="page-body">
            <section className="editorial-intro">
              <p className="editorial-kicker">
                {session ? `${session.nickname}님의 구매 리서치 데스크` : "PERSONAL BUYING DESK"}
              </p>
              <h2 className="editorial-headline">메모해 둔 카테고리, 사기 전에 한 번에 비교</h2>
            </section>

            {!isStandaloneMode() && !installBannerDismissed && (
              <div className="install-banner" role="region" aria-label="홈 화면 추가 안내">
                <div className="install-banner-body">
                  <span className="guide-icon" aria-hidden="true">
                    <Smartphone size={16} />
                  </span>
                  <div>
                    <strong>홈 화면에 앱처럼 두고 알림 받기</strong>
                    <p>다운로드 없이 10초 만에 아이콘 추가하고 리포트 도착 알림을 받아보세요.</p>
                  </div>
                </div>
                <div className="install-banner-actions">
                  <button type="button" className="btn-primary btn-sm" onClick={() => setSyncOpen(true)}>
                    방법 보기
                  </button>
                  <button
                    type="button"
                    className="icon-btn-ghost"
                    aria-label="설치 안내 닫기"
                    onClick={() => setInstallBannerDismissed(true)}
                  >
                    <X size={15} />
                  </button>
                </div>
              </div>
            )}

            <form className="quick-add" onSubmit={handleQuickAdd}>
              <input
                type="text"
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                placeholder="카테고리 입력 (예: 공기청정기, 제습기)"
              />
              <button type="submit" className="btn-primary">
                추가
              </button>
            </form>

            <div className="filter-row" role="group" aria-label="상태 필터">
              {(
                [
                  ["all", "전체"],
                  ["active", "추적 중"],
                  ["snoozed", "보류"],
                  ["purchased", "구매 완료"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className="chip"
                  aria-pressed={statusFilter === key}
                  onClick={() => setStatusFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="wish-list">
              {visibleItems.length === 0 ? (
                <div className="card">
                  <p className="report-lead">
                    아직 담아둔 카테고리가 없어요. 위 입력창에 <strong>가습기</strong>를 입력해 바로 분석 리포트를 확인해 보세요!
                  </p>
                </div>
              ) : (
                visibleItems.map((item) => {
                  const badge = statusBadge(item);
                  const report = item.latest_report;
                  const modelCount = report
                    ? report.subtype_lineups.reduce((acc, l) => acc + l.models.length, 0)
                    : 0;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className="wish-card"
                      onClick={() => setSelectedId(item.id)}
                    >
                      <div className="wish-card-head">
                        <span className="wish-title">{item.normalized_category}</span>
                        <span className={badge.className}>{badge.label}</span>
                      </div>
                      <p className="wish-summary">
                        {report
                          ? report.executive_summary
                          : `메모 원문: ${item.raw_text} · 다음 리서치 주기에서 카테고리 마스터 분석을 생성합니다.`}
                      </p>
                      <div className="wish-meta">
                        {report ? (
                          <>
                            <span>유형 {report.subtypes.length}개</span>
                            <span>·</span>
                            <span>인기 모델 {modelCount}개</span>
                            <span>·</span>
                            <span>VS 쟁점 {report.vs_debates.length}건</span>
                          </>
                        ) : (
                          <span>리서치 대기 중</span>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </main>
        </>
      )}

      <SyncSheet open={syncOpen} onClose={() => setSyncOpen(false)} apiBaseUrl={resolvedApiBase} />
      <JoinSheet
        open={joinOpen}
        onClose={() => setJoinOpen(false)}
        apiBaseUrl={apiBaseUrl}
        onJoined={handleJoined}
      />

      {toast && (
        <div className="toast" role="status" aria-live="polite">
          <span>{toast.message}</span>
          {toast.itemId && toast.prevStatus && (
            <button type="button" onClick={handleUndo}>
              실행 취소
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default App;
