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
  if (item.status === "purchased") return { label: "구매 완료", className: "status-dot status-purchased" };
  if (item.status === "snoozed") return { label: "보류", className: "status-dot status-snoozed" };
  if (item.latest_report) return { label: "분석 완료", className: "status-dot status-ready" };
  return { label: "분석 대기", className: "status-dot" };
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
  const [pendingCategory, setPendingCategory] = useState<string | null>(null);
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

  async function persistNewCategory(trimmed: string, activeSession: UserSession): Promise<boolean> {
    try {
      const res = await fetch(`${apiBaseUrl}/api/items`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${activeSession.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ raw_text: trimmed }),
      });
      if (res.status === 401) {
        handleLogout();
        setPendingCategory(trimmed);
        setJoinOpen(true);
        setToast({ message: "세션이 만료되었어요. 다시 입장해 주세요." });
        return false;
      }
      if (!res.ok) {
        setToast({ message: "서버 저장에 실패했어요. 잠시 후 다시 시도해 주세요." });
        return false;
      }
      const data = (await res.json()) as { item: WishItem; cache_hit?: boolean };
      setItems((prev) => [data.item, ...prev.filter((i) => i.id !== data.item.id)]);
      setToast({
        message: data.cache_hit
          ? "이미 분석된 카테고리 리포트를 바로 불러왔어요!"
          : `‘${data.item.normalized_category}’ 저장 완료! 다음 분석 주기에 리포트가 채워집니다.`,
      });
      return true;
    } catch {
      setToast({ message: "네트워크 오류로 저장하지 못했어요. 다시 시도해 주세요." });
      return false;
    }
  }

  async function handleJoined(nextSession: UserSession) {
    try {
      window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(nextSession));
    } catch {
      // ignore storage errors
    }
    if (pendingCategory) {
      const toSave = pendingCategory;
      setPendingCategory(null);
      setNewCategory("");
      await persistNewCategory(toSave, nextSession);
    } else {
      setToast({ message: `${nextSession.nickname}님, 환영해요!` });
    }
    setSession(nextSession);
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

    // 실제 배포 환경에서 미입장 상태면 가짜 로컬 저장 대신 입장 시트를 열어 저장을 보장
    if (!initialItems && !session) {
      setPendingCategory(trimmed);
      setJoinOpen(true);
      return;
    }

    setNewCategory("");

    if (session) {
      await persistNewCategory(trimmed, session);
      return;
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
    if (nextStatus === "archived") {
      setSelectedId(null);
    }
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
              <span className="brand-mark" aria-hidden="true" />
              <h1 className="brand-title">추천장인</h1>
            </div>
            <div className="top-actions">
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
              <button type="button" className="icon-btn icon-btn-outline" onClick={() => setSyncOpen(true)}>
                <SlidersHorizontal size={14} />
                앱 설치 · 연동
              </button>
            </div>
          </header>

          <main className="page-body">
            <section className="editorial-intro">
              {session && <p className="editorial-sub">{session.nickname}님의 구매 리서치 데스크</p>}
              <h2 className="editorial-headline">사기 전에 한 번에 비교하는 카테고리 리포트</h2>
            </section>

            {!isStandaloneMode() && !installBannerDismissed && (
              <div className="install-banner" role="region" aria-label="홈 화면 추가 안내">
                <div className="install-banner-body">
                  <Smartphone size={15} />
                  <span>
                    <strong>홈 화면에 앱처럼 두고 알림 받기</strong> · 10초 설정
                  </span>
                </div>
                <div className="install-banner-actions">
                  <button type="button" className="text-action-btn" onClick={() => setSyncOpen(true)}>
                    방법 보기
                  </button>
                  <button
                    type="button"
                    className="icon-btn-ghost"
                    aria-label="설치 안내 닫기"
                    onClick={() => setInstallBannerDismissed(true)}
                  >
                    <X size={14} />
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
                <div className="card-subtle" style={{ marginTop: 14 }}>
                  <p className="report-lead" style={{ marginBottom: 10 }}>
                    아직 담아둔 카테고리가 없어요. 이미 분석이 끝난 인기 카테고리를 1탭으로 바로 담아보세요!
                  </p>
                  <div className="quick-pick-chips">
                    {["가습기", "공기청정기", "제습기"].map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        className="link-btn"
                        onClick={() => {
                          if (session) {
                            void persistNewCategory(cat, session);
                          } else {
                            setPendingCategory(cat);
                            setJoinOpen(true);
                          }
                        }}
                      >
                        + {cat}
                      </button>
                    ))}
                  </div>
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
                      className="wish-row"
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
        onClose={() => {
          setJoinOpen(false);
          setPendingCategory(null);
        }}
        apiBaseUrl={apiBaseUrl}
        reasonMessage={
          pendingCategory
            ? `‘${pendingCategory}’를 서버에 저장하려면 먼저 닉네임과 초대코드로 1번만 입장해 주세요. 입장하면 바로 자동 저장됩니다.`
            : null
        }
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
