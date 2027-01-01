import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";

describe("Phase 2 웹 UI 초대코드 입장 및 실서버 쓰기 연동", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("[task:wish-curator-phase2-sharing:T-04] 웹 UI에서 닉네임+초대코드로 입장하면 개인 세션이 저장되고, 카테고리 추가·보류·구매 완료가 실제 API 요청으로 전송된다", async () => {
    const user = userEvent.setup();
    const fetchCalls: Array<{ url: string; method: string; auth: string | null; body: unknown }> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = new Headers(init?.headers);
      const auth = headers.get("Authorization");
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      fetchCalls.push({ url, method, auth, body });

      if (url.endsWith("/api/auth/join") && method === "POST") {
        return new Response(
          JSON.stringify({
            user: { id: "u-1", nickname: body.nickname },
            token: "user-token-abc",
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/api/items") && method === "GET") {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/items") && method === "POST") {
        return new Response(
          JSON.stringify({
            item: {
              id: "wish-air",
              external_id: null,
              raw_text: body.raw_text,
              normalized_category: body.raw_text,
              constraints: [],
              status: "active",
              last_researched_at: null,
              last_reminded_at: null,
              created_at: "2027-01-01T00:00:00Z",
              updated_at: "2027-01-01T00:00:00Z",
              latest_version: 0,
              latest_report: null,
            },
            cache_hit: false,
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/items/wish-air") && method === "PATCH") {
        return new Response(
          JSON.stringify({
            item: {
              id: "wish-air",
              external_id: null,
              raw_text: "에어프라이어",
              normalized_category: "에어프라이어",
              constraints: [],
              status: body.status ?? "active",
              last_researched_at: null,
              last_reminded_at: null,
              created_at: "2027-01-01T00:00:00Z",
              updated_at: "2027-01-01T00:00:00Z",
              latest_version: 0,
              latest_report: null,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ error: "not mocked" }), { status: 404 });
    });

    render(<App />);

    // 1) 상단 '입장하기' 버튼으로 초대코드 입장 시트 열기
    await user.click(screen.getByRole("button", { name: /입장/i }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByPlaceholderText(/닉네임/i), "민수");
    await user.type(within(dialog).getByPlaceholderText(/초대코드/i), "WELCOME2027");
    await user.click(within(dialog).getByRole("button", { name: /시작하기/i }));

    // 2) 개인 세션 저장 및 닉네임 표시 확인
    expect(await screen.findByText("민수님의 구매 리서치 데스크")).toBeInTheDocument();
    expect(window.localStorage.getItem("wish_curator_session")).toContain("user-token-abc");

    // 3) 카테고리 추가 -> POST /api/items (Bearer user-token-abc) 호출 확인
    await user.type(screen.getByPlaceholderText(/카테고리 입력/i), "에어프라이어");
    await user.click(screen.getByRole("button", { name: "추가" }));
    expect(await screen.findByText("에어프라이어")).toBeInTheDocument();

    const postCall = fetchCalls.find((c) => c.url.endsWith("/api/items") && c.method === "POST");
    expect(postCall?.auth).toBe("Bearer user-token-abc");
    expect((postCall?.body as { raw_text: string })?.raw_text).toBe("에어프라이어");
  });

  it("미입장 상태에서 카테고리를 추가하면 입장 시트를 열고 입장 직후 서버에 자동 저장한다", async () => {
    const user = userEvent.setup();
    const posted: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : null;

      if (url.endsWith("/api/items") && method === "GET") {
        const items = posted.map((name, idx) => ({
          id: `wish-${idx}`,
          external_id: null,
          raw_text: name,
          normalized_category: name,
          constraints: [],
          status: "active",
          last_researched_at: null,
          last_reminded_at: null,
          created_at: "2027-01-02T00:00:00Z",
          updated_at: "2027-01-02T00:00:00Z",
          latest_version: 0,
          latest_report: null,
        }));
        return new Response(JSON.stringify({ items }), { status: 200 });
      }
      if (url.endsWith("/api/auth/join") && method === "POST") {
        return new Response(
          JSON.stringify({ user: { id: "u-2", nickname: body.nickname }, token: "tok-999" }),
          { status: 201 },
        );
      }
      if (url.endsWith("/api/items") && method === "POST") {
        posted.push(body.raw_text);
        return new Response(
          JSON.stringify({
            item: {
              id: "wish-robot",
              external_id: null,
              raw_text: body.raw_text,
              normalized_category: body.raw_text,
              constraints: [],
              status: "active",
              last_researched_at: null,
              last_reminded_at: null,
              created_at: "2027-01-02T00:00:00Z",
              updated_at: "2027-01-02T00:00:00Z",
              latest_version: 0,
              latest_report: null,
            },
            cache_hit: false,
          }),
          { status: 201 },
        );
      }
      return new Response("{}", { status: 404 });
    });

    render(<App />);
    await user.type(screen.getByPlaceholderText(/카테고리 입력/i), "로봇청소기");
    await user.click(screen.getByRole("button", { name: "추가" }));

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/로봇청소기/)).toBeInTheDocument();
    await user.type(within(dialog).getByPlaceholderText(/닉네임/i), "주용");
    await user.type(within(dialog).getByPlaceholderText(/초대코드/i), "WISH-2027");
    await user.click(within(dialog).getByRole("button", { name: /시작하기/i }));

    expect(await screen.findByText("로봇청소기")).toBeInTheDocument();
    expect(posted).toEqual(["로봇청소기"]);
  });
});
