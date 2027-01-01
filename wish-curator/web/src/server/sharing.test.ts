import { describe, expect, it, vi } from "vitest";
import demoHumidifier from "../data/demo-humidifier.json";
import type { CategoryMasterReport } from "../types/curator";
import { createMemoryStore, handleApiRequest } from "./router";

const ADMIN_TOKEN = "admin-secret";
const INVITE_CODE = "WELCOME2027";

describe("Phase 2 멀티유저 · 초대코드 · 공용 카테고리 캐시", () => {
  it("[task:wish-curator-phase2-sharing:T-01] POST /api/auth/join이 올바른 초대코드로 사용자(user_id + 개인 토큰)를 생성하고, 틀린 초대코드는 403을 반환한다", async () => {
    const store = createMemoryStore();
    const env = { store, apiToken: ADMIN_TOKEN, inviteCode: INVITE_CODE };

    const badRes = await handleApiRequest(
      new Request("https://curator.example/api/auth/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nickname: "민수", invite_code: "WRONG" }),
      }),
      env,
    );
    expect(badRes.status).toBe(403);

    const okRes = await handleApiRequest(
      new Request("https://curator.example/api/auth/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nickname: "민수", invite_code: INVITE_CODE }),
      }),
      env,
    );
    expect(okRes.status).toBe(201);
    const data = (await okRes.json()) as {
      user: { id: string; nickname: string };
      token: string;
    };
    expect(data.user.id).toBeTruthy();
    expect(data.user.nickname).toBe("민수");
    expect(data.token.length).toBeGreaterThan(16);
  });

  it("[task:wish-curator-phase2-sharing:T-02] 서로 다른 두 사용자(A, B)가 각자 위시리스트를 추가·조회·수정할 때 서로의 목록이 격리되어 보인다", async () => {
    const store = createMemoryStore();
    const env = { store, apiToken: ADMIN_TOKEN, inviteCode: INVITE_CODE };

    const join = async (nickname: string) => {
      const r = await handleApiRequest(
        new Request("https://curator.example/api/auth/join", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ nickname, invite_code: INVITE_CODE }),
        }),
        env,
      );
      return (await r.json()) as { user: { id: string }; token: string };
    };

    const userA = await join("철수");
    const userB = await join("영희");

    const createA = await handleApiRequest(
      new Request("https://curator.example/api/items", {
        method: "POST",
        headers: { Authorization: `Bearer ${userA.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ raw_text: "가습기" }),
      }),
      env,
    );
    expect(createA.status).toBe(201);
    const itemA = ((await createA.json()) as { item: { id: string } }).item;

    await handleApiRequest(
      new Request("https://curator.example/api/items", {
        method: "POST",
        headers: { Authorization: `Bearer ${userB.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ raw_text: "에어프라이어" }),
      }),
      env,
    );

    const listA = await handleApiRequest(
      new Request("https://curator.example/api/items", {
        headers: { Authorization: `Bearer ${userA.token}` },
      }),
      env,
    );
    const listB = await handleApiRequest(
      new Request("https://curator.example/api/items", {
        headers: { Authorization: `Bearer ${userB.token}` },
      }),
      env,
    );
    const itemsA = ((await listA.json()) as { items: Array<{ raw_text: string }> }).items;
    const itemsB = ((await listB.json()) as { items: Array<{ raw_text: string }> }).items;

    expect(itemsA.map((i) => i.raw_text)).toEqual(["가습기"]);
    expect(itemsB.map((i) => i.raw_text)).toEqual(["에어프라이어"]);

    // B가 A의 항목을 수정 시도 -> 403 또는 404 차단
    const crossPatch = await handleApiRequest(
      new Request(`https://curator.example/api/items/${itemA.id}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${userB.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ status: "purchased" }),
      }),
      env,
    );
    expect([403, 404]).toContain(crossPatch.status);
  });

  it("[task:wish-curator-phase2-sharing:T-03] 사용자 A가 이미 분석된 카테고리(가습기)의 리포트를 저장한 뒤 사용자 B가 같은 카테고리를 추가하면, 재분석 없이 공용 캐시 리포트가 즉시 반환된다", async () => {
    const store = createMemoryStore();
    const dispatchSpy = vi.fn(async () => {});
    const env = {
      store,
      apiToken: ADMIN_TOKEN,
      inviteCode: INVITE_CODE,
      onDispatchResearch: dispatchSpy,
    };

    const join = async (nickname: string) => {
      const r = await handleApiRequest(
        new Request("https://curator.example/api/auth/join", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ nickname, invite_code: INVITE_CODE }),
        }),
        env,
      );
      return (await r.json()) as { user: { id: string }; token: string };
    };

    const userA = await join("철수");
    const userB = await join("영희");

    // 1) A가 가습기 추가 -> 캐시 없으므로 리서치 워커 디스패치 1회
    const createA = await handleApiRequest(
      new Request("https://curator.example/api/items", {
        method: "POST",
        headers: { Authorization: `Bearer ${userA.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ raw_text: "가습기" }),
      }),
      env,
    );
    const itemA = ((await createA.json()) as { item: { id: string } }).item;
    expect(dispatchSpy).toHaveBeenCalledTimes(1);

    // 2) 워커가 관리자 토큰으로 가습기 리포트 저장 -> 공용 캐시에도 저장됨
    const saveRep = await handleApiRequest(
      new Request("https://curator.example/api/reports", {
        method: "POST",
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          wish_item_id: itemA.id,
          report: demoHumidifier as unknown as CategoryMasterReport,
          report_markdown: "# 가습기",
          diff_summary: "최초 분석",
        }),
      }),
      env,
    );
    expect(saveRep.status).toBe(201);

    // 3) B가 가습기 추가 -> 공용 캐시 즉시 매칭, dispatchSpy 추가 호출 없음!
    const createB = await handleApiRequest(
      new Request("https://curator.example/api/items", {
        method: "POST",
        headers: { Authorization: `Bearer ${userB.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ raw_text: "가습기" }),
      }),
      env,
    );
    expect(createB.status).toBe(201);
    const dataB = (await createB.json()) as {
      item: { latest_report?: CategoryMasterReport | null; latest_version?: number };
      cache_hit?: boolean;
    };
    expect(dataB.cache_hit).toBe(true);
    expect(dataB.item.latest_report?.category).toBe("가습기");
    expect(dispatchSpy).toHaveBeenCalledTimes(1);
  });

  it("[task:wish-curator-phase2-sharing:T-05] 기존 API_TOKEN 기반 /api/sync·/api/reports 워커/단축어 경로가 하위 호환되어 계속 통과한다", async () => {
    const store = createMemoryStore();
    const env = { store, apiToken: ADMIN_TOKEN, inviteCode: INVITE_CODE };

    const syncRes = await handleApiRequest(
      new Request("https://curator.example/api/sync", {
        method: "POST",
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({ items: [{ external_id: "ios-1", raw_text: "제습기" }] }),
      }),
      env,
    );
    expect(syncRes.status).toBe(200);
    const syncData = (await syncRes.json()) as { created: Array<{ id: string; raw_text: string }> };
    expect(syncData.created).toHaveLength(1);

    const repRes = await handleApiRequest(
      new Request("https://curator.example/api/reports", {
        method: "POST",
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          wish_item_id: syncData.created[0].id,
          report: { ...(demoHumidifier as unknown as CategoryMasterReport), category: "제습기" },
          report_markdown: "# 제습기",
        }),
      }),
      env,
    );
    expect(repRes.status).toBe(201);
  });
});
