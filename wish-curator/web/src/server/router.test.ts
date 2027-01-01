import { describe, expect, it, vi } from "vitest";
import demoHumidifier from "../data/demo-humidifier.json";
import type { CategoryMasterReport } from "../types/curator";
import { createMemoryStore, handleApiRequest } from "./router";

const TOKEN = "test-secret-token";
const AUTH_HEADER = { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" };

describe("Cloudflare API router", () => {
  it("[task:wish-curator-phase1:T-01] 인증 없는 쓰기 요청은 401을 반환하고, POST /api/sync가 신규 카테고리를 등록하며 누락된 항목을 보관(archived)한다", async () => {
    const store = createMemoryStore();
    const dispatchSpy = vi.fn(async () => {});
    const env = { store, apiToken: TOKEN, onDispatchResearch: dispatchSpy };

    // 1) 인증 없는 POST -> 401
    const unauthRes = await handleApiRequest(
      new Request("https://curator.example/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: [{ external_id: "rem-1", raw_text: "가습기" }] }),
      }),
      env,
    );
    expect(unauthRes.status).toBe(401);

    // 2) 첫 동기화: 가습기, 공기청정기 등록
    const firstSync = await handleApiRequest(
      new Request("https://curator.example/api/sync", {
        method: "POST",
        headers: AUTH_HEADER,
        body: JSON.stringify({
          items: [
            { external_id: "rem-1", raw_text: "가습기" },
            { external_id: "rem-2", raw_text: "공기청정기" },
          ],
        }),
      }),
      env,
    );
    expect(firstSync.status).toBe(200);
    const firstData = (await firstSync.json()) as { created: Array<{ raw_text: string }>; archived: unknown[] };
    expect(firstData.created).toHaveLength(2);
    expect(firstData.archived).toHaveLength(0);
    expect(dispatchSpy).toHaveBeenCalledTimes(1);

    // 3) 두 번째 동기화: 공기청정기만 남음 -> 가습기는 archived 처리
    const secondSync = await handleApiRequest(
      new Request("https://curator.example/api/sync", {
        method: "POST",
        headers: AUTH_HEADER,
        body: JSON.stringify({
          items: [{ external_id: "rem-2", raw_text: "공기청정기" }],
        }),
      }),
      env,
    );
    expect(secondSync.status).toBe(200);
    const secondData = (await secondSync.json()) as {
      created: unknown[];
      archived: Array<{ external_id: string; status: string }>;
    };
    expect(secondData.created).toHaveLength(0);
    expect(secondData.archived).toHaveLength(1);
    expect(secondData.archived[0].external_id).toBe("rem-1");
    expect(secondData.archived[0].status).toBe("archived");
  });

  it("[task:wish-curator-phase1:T-02] POST /api/reports·GET /api/items·GET /api/items/:id·PATCH /api/items/:id·POST /api/push/subscribe가 리포트 저장·조회·피드백 반영·구독 등록을 처리한다", async () => {
    const store = createMemoryStore();
    const pushSpy = vi.fn(async () => {});
    const env = { store, apiToken: TOKEN, onSendPush: pushSpy };

    // 1) 항목 생성
    const createRes = await handleApiRequest(
      new Request("https://curator.example/api/items", {
        method: "POST",
        headers: AUTH_HEADER,
        body: JSON.stringify({ raw_text: "가습기" }),
      }),
      env,
    );
    expect(createRes.status).toBe(201);
    const { item } = (await createRes.json()) as { item: { id: string } };

    // 2) 푸시 구독 등록
    const subRes = await handleApiRequest(
      new Request("https://curator.example/api/push/subscribe", {
        method: "POST",
        headers: AUTH_HEADER,
        body: JSON.stringify({
          endpoint: "https://web.push.apple.com/test-sub",
          keys: { p256dh: "p256-key", auth: "auth-key" },
        }),
      }),
      env,
    );
    expect(subRes.status).toBe(201);

    // 3) 리포트 저장 -> 푸시 트리거 호출
    const reportRes = await handleApiRequest(
      new Request("https://curator.example/api/reports", {
        method: "POST",
        headers: AUTH_HEADER,
        body: JSON.stringify({
          wish_item_id: item.id,
          report: demoHumidifier as unknown as CategoryMasterReport,
          report_markdown: "# 가습기",
          diff_summary: "최초 분석 완료",
        }),
      }),
      env,
    );
    expect(reportRes.status).toBe(201);
    expect(pushSpy).toHaveBeenCalledTimes(1);

    // 4) 목록 및 상세 조회
    const listRes = await handleApiRequest(new Request("https://curator.example/api/items"), env);
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as { items: Array<{ id: string; latest_version: number }> };
    expect(listData.items).toHaveLength(1);
    expect(listData.items[0].latest_version).toBe(1);

    const detailRes = await handleApiRequest(
      new Request(`https://curator.example/api/items/${item.id}`),
      env,
    );
    expect(detailRes.status).toBe(200);
    const detailData = (await detailRes.json()) as {
      item: { id: string };
      reports: Array<{ version: number; report: CategoryMasterReport }>;
    };
    expect(detailData.reports).toHaveLength(1);
    expect(detailData.reports[0].report.category).toBe("가습기");

    // 5) 피드백(조건 추가 + 상태 변경) 반영
    const patchRes = await handleApiRequest(
      new Request(`https://curator.example/api/items/${item.id}`, {
        method: "PATCH",
        headers: AUTH_HEADER,
        body: JSON.stringify({ status: "snoozed", constraints: ["가열식만", "20만원 이하"] }),
      }),
      env,
    );
    expect(patchRes.status).toBe(200);
    const patchData = (await patchRes.json()) as { item: { status: string; constraints: string[] } };
    expect(patchData.item.status).toBe("snoozed");
    expect(patchData.item.constraints).toEqual(["가열식만", "20만원 이하"]);
  });
});
