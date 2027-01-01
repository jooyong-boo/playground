import { ArrowLeft, ArrowUpDown, ExternalLink, LayoutGrid, Table2, Trash2 } from "lucide-react";
import { useState } from "react";
import type { CategoryMasterReport, ModelCard, WishItem, WishStatus } from "../types/curator";

type ReportTab = "overview" | "decision" | "models" | "vs";
type ModelViewMode = "table" | "cards";
type ModelSortMode = "default" | "price_asc";

interface ReportViewProps {
  item: WishItem;
  onBack: () => void;
  onStatusChange: (itemId: string, nextStatus: WishStatus, label: string) => void;
  onAddConstraint: (itemId: string, constraint: string) => void;
}

function naverUrl(model: string): string {
  return `https://search.shopping.naver.com/search/all?query=${encodeURIComponent(model)}&sort=price_asc`;
}

function coupangUrl(model: string): string {
  return `https://www.coupang.com/np/search?q=${encodeURIComponent(model)}&sorter=salePriceAsc`;
}

function danawaUrl(model: string): string {
  return `https://search.danawa.com/dsearch.php?k1=${encodeURIComponent(model)}&sort=priceASC`;
}

function safeHttpUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function parseComparablePrice(model: ModelCard): number {
  if (typeof model.price_krw === "number" && model.price_krw > 0) return model.price_krw;
  const match = model.price_display.replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*만/);
  if (match) return Math.round(Number(match[1]) * 10000);
  const rawNum = model.price_display.replace(/,/g, "").match(/(\d{4,})/);
  if (rawNum) return Number(rawNum[1]);
  return Number.MAX_SAFE_INTEGER;
}

function formatKrw(price: number): string {
  return `${price.toLocaleString("ko-KR")}원`;
}

function ProductThumb({ model, imageUrl, size = "md" }: { model: string; imageUrl?: string | null; size?: "sm" | "md" }) {
  const [imgFailed, setImgFailed] = useState(false);
  const safeSrc = safeHttpUrl(imageUrl);
  const brand = model.trim().split(/\s+/)[0] || model.slice(0, 2);
  const shortBrand = brand.slice(0, 4);

  if (safeSrc && !imgFailed) {
    return (
      <img
        src={safeSrc}
        alt={model}
        className={`product-thumb product-thumb-${size}`}
        loading="lazy"
        onError={() => setImgFailed(true)}
      />
    );
  }

  return (
    <div className={`product-thumb product-thumb-${size} product-thumb-fallback`} aria-hidden="true">
      <span>{shortBrand}</span>
    </div>
  );
}

export function ReportView({ item, onBack, onStatusChange, onAddConstraint }: ReportViewProps) {
  const [tab, setTab] = useState<ReportTab>("overview");
  const [selectedSubtype, setSelectedSubtype] = useState<string>("전체");
  const [modelViewMode, setModelViewMode] = useState<ModelViewMode>("table");
  const [sortMode, setSortMode] = useState<ModelSortMode>("default");
  const [summaryExpanded, setSummaryExpanded] = useState(false);
  const [constraintOpen, setConstraintOpen] = useState(false);
  const [constraintInput, setConstraintInput] = useState("");

  const report: CategoryMasterReport | null = item.latest_report ?? null;

  if (!report) {
    return (
      <div>
        <div className="topbar">
          <button type="button" className="icon-btn" onClick={onBack}>
            <ArrowLeft size={15} /> 목록
          </button>
          <span className="status-dot">분석 대기</span>
        </div>
        <div className="page-body">
          <h1 className="card-title" style={{ fontSize: "1.4rem" }}>
            {item.normalized_category}
          </h1>
          <p className="report-lead">
            아직 리서치 워커가 분석을 완료하지 않았습니다. 다음 리서치 주기에 카테고리 마스터 리포트가 자동으로 채워집니다.
          </p>
        </div>
      </div>
    );
  }

  const subtypeNames = report.subtype_lineups.map((l) => l.subtype);
  const visibleLineups =
    selectedSubtype === "전체"
      ? report.subtype_lineups
      : report.subtype_lineups.filter((l) => l.subtype === selectedSubtype);

  const flatModels: Array<{ subtype: string; model: ModelCard }> = visibleLineups.flatMap((lineup) =>
    lineup.models.map((m) => ({ subtype: lineup.subtype, model: m })),
  );

  const sortedFlatModels =
    sortMode === "price_asc"
      ? [...flatModels].sort((a, b) => parseComparablePrice(a.model) - parseComparablePrice(b.model))
      : flatModels;

  const totalModels = report.subtype_lineups.reduce((acc, s) => acc + s.models.length, 0);

  function submitConstraint(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = constraintInput.trim();
    if (!trimmed) return;
    onAddConstraint(item.id, trimmed);
    setConstraintInput("");
    setConstraintOpen(false);
  }

  return (
    <div>
      <header className="topbar">
        <button type="button" className="icon-btn" onClick={onBack}>
          <ArrowLeft size={16} /> 목록
        </button>
        <div className="top-actions">
          <span className="wish-meta">
            유형 {report.subtypes.length} · 모델 {totalModels}
          </span>
          <button
            type="button"
            className="icon-btn-ghost"
            aria-label="목록에서 삭제"
            title="목록에서 삭제"
            onClick={() => onStatusChange(item.id, "archived", `‘${report.category}’를 목록에서 삭제했어요`)}
          >
            <Trash2 size={15} />
          </button>
        </div>
      </header>

      <section className="report-hero">
        <h1>{report.category}</h1>
        <p className={`report-lead ${summaryExpanded ? "" : "report-lead-clamped"}`}>
          {report.executive_summary}
        </p>
        {report.executive_summary.length > 75 && (
          <button
            type="button"
            className="text-action-btn"
            style={{ padding: "4px 0 0", marginTop: 2 }}
            onClick={() => setSummaryExpanded((v) => !v)}
          >
            {summaryExpanded ? "접기" : "요약 더보기"}
          </button>
        )}
        {item.constraints.length > 0 && (
          <div className="constraint-tags">
            {item.constraints.map((c) => (
              <span key={c} className="constraint-tag">
                {c}
              </span>
            ))}
          </div>
        )}
      </section>

      <nav className="tablist" role="tablist" aria-label="리포트 섹션">
        {(
          [
            ["overview", "요약·유형"],
            ["decision", "상황별 선택"],
            ["models", "모델 비교"],
            ["vs", "VS 쟁점"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className="tab-btn"
            onClick={() => {
              setTab(key);
              if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
                window.scrollTo({ top: 0, behavior: "smooth" });
              }
            }}
          >
            {label}
          </button>
        ))}
      </nav>

      <main className="page-body">
        {tab === "overview" && (
          <div className="section-stack">
            {report.subtypes.map((st, idx) => (
              <article key={st.name} className="entry-block">
                <span className="entry-index">0{idx + 1}</span>
                <h2 className="card-title">{st.name}</h2>
                <p className="report-lead">{st.how_it_works}</p>

                <div className="pros-cons">
                  <div className="note-pro">
                    <strong>장점</strong>
                    <p style={{ margin: 0 }}>{st.pros}</p>
                  </div>
                  <div className="note-con">
                    <strong>단점 · 주의</strong>
                    <p style={{ margin: 0 }}>{st.cons}</p>
                  </div>
                </div>

                <div className="spec-list">
                  <div className="spec-row">
                    <span className="kv-label">세척 · 유지비</span>
                    <span className="kv-value">{st.maintenance}</span>
                  </div>
                  <div className="spec-row">
                    <span className="kv-label">추천 대상</span>
                    <span className="kv-value">{st.best_for}</span>
                  </div>
                </div>
              </article>
            ))}

            <article className="card-subtle">
              <h2 className="card-title">구매 전 체크리스트 & 시세 동향</h2>
              <p className="report-lead" style={{ marginBottom: 10 }}>
                {report.market_timing}
              </p>
              <ul className="plain-list" style={{ fontSize: "0.86rem", color: "var(--ink-secondary)" }}>
                {report.must_check_before_buy.map((chk) => (
                  <li key={chk}>{chk}</li>
                ))}
              </ul>
            </article>
          </div>
        )}

        {tab === "decision" && (
          <div className="section-stack">
            {report.decision_matrix.map((rule, idx) => (
              <article key={rule.situation} className="entry-block">
                <span className="entry-index">
                  0{idx + 1} · {rule.recommended_subtype}
                </span>
                <h2 className="card-title">{rule.situation}</h2>
                <p className="report-lead">{rule.reason}</p>
                <div className="spec-row" style={{ marginTop: 10, borderTop: "1px solid var(--line)" }}>
                  <span className="kv-label">먼저 볼 대표 모델</span>
                  <span className="kv-value" style={{ fontWeight: 700 }}>
                    {rule.representative_models.join(" · ")}
                  </span>
                </div>
              </article>
            ))}
          </div>
        )}

        {tab === "models" && (
          <div>
            <div className="filter-row" role="group" aria-label="세부 유형 필터" style={{ marginBottom: 12 }}>
              {["전체", ...subtypeNames].map((name) => (
                <button
                  key={name}
                  type="button"
                  className="chip"
                  aria-pressed={selectedSubtype === name}
                  onClick={() => setSelectedSubtype(name)}
                >
                  {name}
                </button>
              ))}
            </div>

            <div className="compare-toolbar">
              <div className="segmented" role="group" aria-label="보기 방식">
                <button
                  type="button"
                  className="segmented-btn"
                  aria-pressed={modelViewMode === "table"}
                  onClick={() => setModelViewMode("table")}
                >
                  <Table2 size={14} /> 표로 비교
                </button>
                <button
                  type="button"
                  className="segmented-btn"
                  aria-pressed={modelViewMode === "cards"}
                  onClick={() => setModelViewMode("cards")}
                >
                  <LayoutGrid size={14} /> 상세 보기
                </button>
              </div>

              <button
                type="button"
                className="icon-btn icon-btn-outline"
                onClick={() => setSortMode((m) => (m === "default" ? "price_asc" : "default"))}
              >
                <ArrowUpDown size={13} />
                {sortMode === "price_asc" ? "낮은 가격순" : "유형별 정렬"}
              </button>
            </div>

            {modelViewMode === "table" ? (
              <div>
                <p className="wish-meta" style={{ margin: "0 0 8px" }}>
                  좌우로 밀어서 스펙과 최저가를 한눈에 비교해 보세요.
                </p>
                <div className="spec-table-wrap">
                  <table className="spec-table">
                    <thead>
                      <tr>
                        <th className="sticky-col">모델 · 시세</th>
                        {report.comparison_axes.map((axis) => (
                          <th key={axis}>{axis}</th>
                        ))}
                        <th>최저가 비교</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sortedFlatModels.map(({ subtype, model: m }) => {
                        const specMap = new Map(m.specs.map((s) => [s.axis, s.value]));
                        return (
                          <tr key={`${subtype}-${m.model}`}>
                            <th scope="row" className="sticky-col">
                              <div className="table-model-cell">
                                <ProductThumb model={m.model} imageUrl={m.image_url} size="sm" />
                                <div className="table-model-meta">
                                  <span className="table-subtype">{subtype}</span>
                                  <strong className="table-model-name">{m.model}</strong>
                                  <span className="price-figure" style={{ fontSize: "0.84rem" }}>
                                    {m.price_display}
                                  </span>
                                </div>
                              </div>
                            </th>
                            {report.comparison_axes.map((axis) => (
                              <td key={axis}>{specMap.get(axis) ?? "-"}</td>
                            ))}
                            <td>
                              <div className="table-links">
                                <a href={naverUrl(m.model)} target="_blank" rel="noreferrer">
                                  네이버
                                </a>
                                <a href={coupangUrl(m.model)} target="_blank" rel="noreferrer">
                                  쿠팡
                                </a>
                                <a href={danawaUrl(m.model)} target="_blank" rel="noreferrer">
                                  다나와
                                </a>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <div className="section-stack">
                {sortedFlatModels.map(({ subtype, model: m }) => (
                  <article key={`${subtype}-${m.model}`} className="entry-block">
                    <div className="model-header-row">
                      <ProductThumb model={m.model} imageUrl={m.image_url} size="md" />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <span className="entry-index">{subtype}</span>
                        <h3 className="card-title" style={{ margin: "0 0 2px" }}>
                          {m.model}
                        </h3>
                        <p className="wish-meta" style={{ margin: 0 }}>
                          {m.position}
                        </p>
                      </div>
                      <span className="price-figure">{m.price_display}</span>
                    </div>

                    <div className="spec-list">
                      {m.specs.map((sp) => (
                        <div key={sp.axis} className="spec-row">
                          <span className="kv-label">{sp.axis}</span>
                          <span className="kv-value">{sp.value}</span>
                        </div>
                      ))}
                    </div>

                    <div className="pros-cons">
                      <div className="note-pro">
                        <strong>장점</strong>
                        <ul>
                          {m.pros.map((p) => (
                            <li key={p}>{p}</li>
                          ))}
                        </ul>
                      </div>
                      <div className="note-con">
                        <strong>실사용 단점 · 고질병</strong>
                        <ul>
                          {m.cons_and_issues.map((c) => (
                            <li key={c}>{c}</li>
                          ))}
                        </ul>
                      </div>
                    </div>

                    {m.price_offers && m.price_offers.length > 0 && (
                      <div className="offers-box">
                        <span className="kv-label">판매처별 최저가</span>
                        <ul className="offers-list">
                          {m.price_offers.slice(0, 3).map((offer, idx) => {
                            const href = safeHttpUrl(offer.url);
                            return (
                              <li key={`${offer.mall}-${offer.price_krw}`}>
                                <span>
                                  {idx === 0 && <strong className="lowest-tag">최저</strong>} {offer.mall}
                                </span>
                                {href ? (
                                  <a href={href} target="_blank" rel="noreferrer">
                                    {formatKrw(offer.price_krw)}
                                  </a>
                                ) : (
                                  <span>{formatKrw(offer.price_krw)}</span>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    )}

                    <div className="link-row">
                      <a className="link-btn" href={naverUrl(m.model)} target="_blank" rel="noreferrer">
                        네이버 최저가 <ExternalLink size={12} />
                      </a>
                      <a className="link-btn" href={coupangUrl(m.model)} target="_blank" rel="noreferrer">
                        쿠팡 최저가 <ExternalLink size={12} />
                      </a>
                      <a className="link-btn" href={danawaUrl(m.model)} target="_blank" rel="noreferrer">
                        다나와 <ExternalLink size={12} />
                      </a>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === "vs" && (
          <div className="section-stack">
            {report.vs_debates.map((vs, idx) => {
              const vsHref = safeHttpUrl(vs.source_url);
              return (
                <article key={vs.title} className="entry-block">
                  <span className="entry-index">VS 0{idx + 1}</span>
                  <h2 className="card-title">{vs.title}</h2>
                  <p className="wish-meta" style={{ margin: "0 0 8px" }}>
                    결정적 차이 · {vs.key_difference}
                  </p>
                  <p className="report-lead">{vs.community_and_youtube_verdict}</p>
                  <div className="vs-split">
                    <div className="vs-side">
                      <span className="vs-label">A를 고를 때</span>
                      <p style={{ margin: 0 }}>{vs.choose_a_if}</p>
                    </div>
                    <div className="vs-side">
                      <span className="vs-label">B를 고를 때</span>
                      <p style={{ margin: 0 }}>{vs.choose_b_if}</p>
                    </div>
                  </div>
                  {vsHref && (
                    <div className="link-row">
                      <a className="link-btn" href={vsHref} target="_blank" rel="noreferrer">
                        출처: {vs.source_title} <ExternalLink size={12} />
                      </a>
                    </div>
                  )}
                </article>
              );
            })}

            {report.sources.length > 0 && (
              <article className="card-subtle">
                <h2 className="card-title">참고 출처</h2>
                <ul className="plain-list" style={{ fontSize: "0.84rem" }}>
                  {report.sources.map((src) => {
                    const href = safeHttpUrl(src.url);
                    return (
                      <li key={src.url}>
                        {href ? (
                          <a href={href} target="_blank" rel="noreferrer">
                            {src.title}
                          </a>
                        ) : (
                          <span>{src.title}</span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </article>
            )}
          </div>
        )}

        {constraintOpen && (
          <form className="card-subtle" style={{ marginTop: 18 }} onSubmit={submitConstraint}>
            <h3 className="card-title">재분석 조건 추가</h3>
            <div className="quick-add" style={{ marginBottom: 0 }}>
              <input
                value={constraintInput}
                onChange={(e) => setConstraintInput(e.target.value)}
                placeholder="예: 가열식 20만원 이하, 침실 저소음"
              />
              <button type="submit" className="btn-primary">
                저장
              </button>
            </div>
          </form>
        )}
      </main>

      <div className="action-bar">
        <button type="button" className="action-btn" onClick={() => setConstraintOpen((v) => !v)}>
          조건 추가
        </button>
        <button
          type="button"
          className="action-btn"
          onClick={() => onStatusChange(item.id, "snoozed", "보류로 옮겼어요")}
        >
          보류
        </button>
        <button
          type="button"
          className="action-btn action-btn-primary"
          onClick={() => onStatusChange(item.id, "purchased", "구매 완료로 표시했어요")}
        >
          구매 완료
        </button>
      </div>
    </div>
  );
}
