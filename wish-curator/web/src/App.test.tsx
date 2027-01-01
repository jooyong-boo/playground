import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import demoHumidifier from "./data/demo-humidifier.json";
import App from "./App";
import type { CategoryMasterReport, WishItem } from "./types/curator";

const SEED_ITEMS: WishItem[] = [
  {
    id: "wish-humidifier",
    external_id: "rem-1",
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
  {
    id: "wish-purifier",
    external_id: "rem-2",
    raw_text: "공기청정기",
    normalized_category: "공기청정기",
    constraints: [],
    status: "active",
    last_researched_at: null,
    last_reminded_at: null,
    created_at: "2026-12-31T10:00:00Z",
    updated_at: "2026-12-31T10:00:00Z",
    latest_version: 0,
    latest_report: null,
  },
];

describe("추천장인 모바일 웹·PWA UI", () => {
  it("[task:wish-curator-phase1:T-03] 모바일 웹 홈 화면이 카테고리 목록·상태 배지·빠른 추가 및 연동/알림 시트(PWA 푸시 구독·iOS 단축어 가이드)를 렌더링하고 동작한다", async () => {
    const user = userEvent.setup();
    render(<App initialItems={SEED_ITEMS} />);

    // 카테고리 목록 및 상태 배지 표시
    expect(screen.getByText("가습기")).toBeInTheDocument();
    expect(screen.getByText("공기청정기")).toBeInTheDocument();
    expect(screen.getByText("분석 완료")).toBeInTheDocument();
    expect(screen.getByText("분석 대기")).toBeInTheDocument();

    // 빠른 추가 폼으로 새 카테고리 추가
    const input = screen.getByPlaceholderText(/카테고리 입력/i);
    await user.type(input, "제습기");
    await user.click(screen.getByRole("button", { name: "추가" }));
    expect(screen.getByText("제습기")).toBeInTheDocument();

    // 홈 화면 추가 안내 배너 및 연동·알림 시트 열기
    expect(screen.getByText(/홈 화면에 앱처럼 두고 알림 받기/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /연동/i }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/1단계 · 아래 공유 버튼 누르기/)).toBeInTheDocument();
    expect(within(dialog).getByText(/iOS 단축어/i)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /푸시 알림 켜기/i })).toBeInTheDocument();
  });

  it("[task:wish-curator-phase1:T-04] 카테고리 마스터 리포트 화면이 실제 가습기-카테고리-마스터.json 데이터로 4개 섹션 탭·유형 필터 칩·VS 대비 카드·하단 피드백 액션(실행 취소 포함)을 동작한다", async () => {
    const user = userEvent.setup();
    render(<App initialItems={SEED_ITEMS} />);

    // 가습기 리포트 열기
    await user.click(screen.getByRole("button", { name: /가습기/i }));

    // 1) 요약·유형 탭 (기본): 4개 세부 유형 노출
    expect(screen.getByRole("tab", { name: "요약·유형" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("가열식")).toBeInTheDocument();
    expect(screen.getByText("자연기화식")).toBeInTheDocument();
    expect(screen.getByText("초음파식")).toBeInTheDocument();
    expect(screen.getByText("복합식")).toBeInTheDocument();

    // 2) 상황별 선택 탭
    await user.click(screen.getByRole("tab", { name: "상황별 선택" }));
    expect(screen.getByText(/조지루시 EE-DVH35K/)).toBeInTheDocument();

    // 3) 모델 비교 탭 + 표로 비교 기본 + 유형 필터 칩 + 상세 보기 전환
    await user.click(screen.getByRole("tab", { name: "모델 비교" }));
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByText("조지루시 EE-DVH35K")).toBeInTheDocument();
    expect(screen.getByText("제로웰 ZWH-500W")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "자연기화식" }));
    expect(screen.getByText("제로웰 ZWH-500W")).toBeInTheDocument();
    expect(screen.queryByText("조지루시 EE-DVH35K")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /상세 보기/i }));
    expect(screen.getAllByRole("link", { name: /쿠팡 최저가/i }).length).toBeGreaterThan(0);

    // 4) VS 쟁점 탭
    await user.click(screen.getByRole("tab", { name: "VS 쟁점" }));
    expect(screen.getByText(/조지루시 EE-DVH35K vs 쿠쿠전자 CH-MS301FW/)).toBeInTheDocument();

    // 5) 하단 피드백 액션 (보류 + 실행 취소)
    await user.click(screen.getByRole("button", { name: "보류" }));
    expect(screen.getByText(/보류로 옮겼어요/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "실행 취소" }));
    expect(screen.queryByText(/보류로 옮겼어요/)).not.toBeInTheDocument();
  });
});
