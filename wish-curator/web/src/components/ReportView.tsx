import { ArrowLeft, ExternalLink } from "lucide-react";
import { useState } from "react";
import type { CategoryMasterReport, WishItem, WishStatus } from "../types/curator";

type ReportTab = "overview" | "decision" | "models" | "vs";

interface ReportViewProps {
  item: WishItem;
  onBack: () => void;
  onStatusChange: (itemId: string, nextStatus: WishStatus, label: string) => void;
  onAddConstraint: (itemId: string, constraint: string) => void;
}

function naverUrl(model: string): string {
  return `https://search.shopping.naver.com/search/all?query=${encodeURIComponent(model)}`;
}

function danawaUrl(model: string): string {
  return `https://search.danawa.com/dsearch.php?k1=${encodeURIComponent(model)}`;
}

function safeHttpUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function ReportView({ item, onBack, onStatusChange, onAddConstraint }: ReportViewProps) {
  const [tab, setTab] = useState<ReportTab>("overview");
  const [selectedSubtype, setSelectedSubtype] = useState<string>("전체");
  const [constraintOpen, setConstraintOpen] = useState(false);
  const [constraintInput, setConstraintInput] = useState("");

  const report: CategoryMasterReport | null = item.latest_report ?? null;

  if (!report) {
    return (
      <div>
        <div className="topbar">
          <button type="button" className="icon-btn" onClick={onBack}>
            <ArrowLeft size={16} /> 목록
          </button>
          <span className="brand-tag">분석 대기</span>
        </div>
        <div className="page-body">
          <div className="card">
            <h1 className="card-title">{item.normalized_category}</h1>
            <p className="report-lead">
              아직 리서치 워커가 분석을 완료하지 않았습니다. GitHub Actions 워커가 실행되면 카테고리 마스터 리포트가 자동으로 채워집니다.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const subtypeNames = report.subtype_lineups.map((l) => l.subtype);
  const visibleLineups =
    selectedSubtype === "전체"
      ? report.subtype_lineups
      : report.subtype_lineups.filter((l) => l.subtype === selectedSubtype);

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
        <span className="brand-tag">
          유형 {report.subtypes.length} · 모델 {totalModels}
        </span>
      </header>

      <section className="report-hero">
        <p className="editorial-kicker">CATEGORY MASTER REPORT</p>
        <h1>{report.category}</h1>
        <p className="report-lead">{report.executive_summary}</p>
        {item.constraints.length > 0 && (
          <div className="filter-row" style={{ marginTop: 10, marginBottom: 0 }}>
            {item.constraints.map((c) => (
              <span key={c} className="badge badge-ready">
                조건: {c}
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
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </nav>

      <main className="page-body">
        {tab === "overview" && (
          <div className="section-stack">
            {report.subtypes.map((st, idx) => (
              <article key={st.name} className="card">
                <div className="wish-card-head">
                  <h2 className="card-title" style={{ margin: 0 }}>
                    {st.name}
                  </h2>
                  <span className="badge badge-pending">유형 0{idx + 1}</span>
                </div>
                <p className="report-lead" style={{ marginTop: 6 }}>
                  {st.how_it_works}
                </p>
                <div className="pros-cons">
                  <div className="box-pro">
                    <strong>장점</strong>
                    <p style={{ margin: "4px 0 0" }}>{st.pros}</p>
                  </div>
                  <div className="box-con">
                    <strong>단점 · 주의</strong>
                    <p style={{ margin: "4px 0 0" }}>{st.cons}</p>
                  </div>
                </div>
                <div className="kv-grid">
                  <div className="kv-box">
                    <span className="kv-label">세척 · 유지비</span>
                    <span className="kv-value">{st.maintenance}</span>
                  </div>
                  <div className="kv-box">
                    <span className="kv-label">추천 대상</span>
                    <span className="kv-value">{st.best_for}</span>
                  </div>
                </div>
              </article>
            ))}

            <article className="card">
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
            {report.decision_matrix.map((rule) => (
              <article key={rule.situation} className="card">
                <div className="wish-card-head">
                  <span className="badge badge-ready">{rule.recommended_subtype}</span>
                </div>
                <h2 className="card-title" style={{ marginTop: 8 }}>
                  {rule.situation}
                </h2>
                <p className="report-lead">{rule.reason}</p>
                <div className="kv-box" style={{ marginTop: 10 }}>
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
            <div className="filter-row" role="group" aria-label="세부 유형 필터">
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

            <div className="section-stack">
              {visibleLineups.map((lineup) => (
                <section key={lineup.subtype} className="section-stack">
                  <div>
                    <p className="editorial-kicker" style={{ marginBottom: 2 }}>
                      {lineup.subtype}
                    </p>
                    <p className="report-lead">{lineup.one_line_verdict}</p>
                  </div>

                  {lineup.models.map((m) => (
                    <article key={m.model} className="card">
                      <div className="wish-card-head">
                        <h3 className="card-title" style={{ margin: 0 }}>
                          {m.model}
                        </h3>
                        <span className="badge badge-ready">{m.price_display}</span>
                      </div>
                      <p className="wish-meta" style={{ margin: "4px 0 0" }}>
                        {m.position}
                      </p>

                      <div className="kv-grid">
                        {m.specs.map((sp) => (
                          <div key={sp.axis} className="kv-box">
                            <span className="kv-label">{sp.axis}</span>
                            <span className="kv-value">{sp.value}</span>
                          </div>
                        ))}
                      </div>

                      <div className="pros-cons">
                        <div className="box-pro">
                          <strong>장점</strong>
                          <ul>
                            {m.pros.map((p) => (
                              <li key={p}>{p}</li>
                            ))}
                          </ul>
                        </div>
                        <div className="box-con">
                          <strong>실사용 단점 · 고질병</strong>
                          <ul>
                            {m.cons_and_issues.map((c) => (
                              <li key={c}>{c}</li>
                            ))}
                          </ul>
                        </div>
                      </div>

                      <div className="link-row">
                        <a className="link-btn" href={naverUrl(m.model)} target="_blank" rel="noreferrer">
                          네이버쇼핑 <ExternalLink size={12} />
                        </a>
                        <a className="link-btn" href={danawaUrl(m.model)} target="_blank" rel="noreferrer">
                          다나와 <ExternalLink size={12} />
                        </a>
                      </div>
                    </article>
                  ))}
                </section>
              ))}
            </div>
          </div>
        )}

        {tab === "vs" && (
          <div className="section-stack">
            {report.vs_debates.map((vs) => (
              <article key={vs.title} className="card">
                <h2 className="card-title">{vs.title}</h2>
                <p className="wish-meta" style={{ margin: "0 0 8px" }}>
                  결정적 차이: {vs.key_difference}
                </p>
                <p className="report-lead">{vs.community_and_youtube_verdict}</p>
                <div className="vs-split">
                  <div className="vs-side">
                    <strong>A를 고를 때</strong>
                    <p style={{ margin: "4px 0 0" }}>{vs.choose_a_if}</p>
                  </div>
                  <div className="vs-side">
                    <strong>B를 고를 때</strong>
                    <p style={{ margin: "4px 0 0" }}>{vs.choose_b_if}</p>
                  </div>
                </div>
                {safeHttpUrl(vs.source_url) && (
                  <div className="link-row">
                    <a className="link-btn" href={safeHttpUrl(vs.source_url)!} target="_blank" rel="noreferrer">
                      출처: {vs.source_title} <ExternalLink size={12} />
                    </a>
                  </div>
                )}
              </article>
            ))}

            {report.sources.length > 0 && (
              <article className="card">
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
          <form className="card" style={{ marginTop: 14 }} onSubmit={submitConstraint}>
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
