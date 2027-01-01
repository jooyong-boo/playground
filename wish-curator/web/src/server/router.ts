import type {
  CategoryMasterReport,
  PushSubscriptionPayload,
  StoredReport,
  WishItem,
  WishStatus,
} from "../types/curator";

export interface CuratorUser {
  id: string;
  nickname: string;
  created_at: string;
}

export interface SharedCategoryCache {
  category_key: string;
  report: CategoryMasterReport;
  report_markdown: string;
  version: number;
  updated_at: string;
}

export interface CuratorStore {
  createUser(nickname: string): Promise<{ user: CuratorUser; token: string }>;
  findUserByToken(token: string): Promise<CuratorUser | null>;
  listItems(status?: WishStatus, userId?: string): Promise<WishItem[]>;
  getItem(id: string): Promise<{ item: WishItem; ownerId: string; reports: StoredReport[] } | null>;
  upsertFromSync(
    entries: Array<{ external_id: string; raw_text: string }>,
    userId?: string,
  ): Promise<{ created: WishItem[]; updated: WishItem[]; archived: WishItem[] }>;
  createItem(
    rawText: string,
    constraints?: string[],
    userId?: string,
  ): Promise<{ item: WishItem; cache_hit: boolean }>;
  updateItem(
    id: string,
    patch: { status?: WishStatus; constraints?: string[]; raw_text?: string },
  ): Promise<WishItem | null>;
  saveReport(
    wishItemId: string,
    report: CategoryMasterReport,
    reportMarkdown: string,
    diffSummary?: string | null,
  ): Promise<StoredReport | null>;
  getSharedCategoryReport(categoryKey: string): Promise<SharedCategoryCache | null>;
  savePushSubscription(sub: PushSubscriptionPayload): Promise<void>;
  listPushSubscriptions(): Promise<PushSubscriptionPayload[]>;
}

export interface ApiEnv {
  store: CuratorStore;
  apiToken: string;
  inviteCode?: string;
  vapidPublicKey?: string;
  onDispatchResearch?: (items: WishItem[]) => Promise<void>;
  onSendPush?: (
    subs: PushSubscriptionPayload[],
    payload: { title: string; body: string; url: string },
  ) => Promise<void>;
}

type Actor =
  | { role: "admin"; userId: string }
  | { role: "user"; userId: string; nickname: string };

const VALID_STATUSES = new Set<WishStatus>(["active", "snoozed", "purchased", "archived"]);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function extractBearer(request: Request): string | null {
  const header = request.headers.get("Authorization") ?? "";
  if (!header.startsWith("Bearer ")) return null;
  const token = header.slice(7).trim();
  return token || null;
}

async function resolveActor(request: Request, env: ApiEnv): Promise<Actor | null> {
  const token = extractBearer(request);
  if (!token) return null;
  if (env.apiToken && token === env.apiToken) {
    return { role: "admin", userId: "owner" };
  }
  const user = await env.store.findUserByToken(token);
  if (user) {
    return { role: "user", userId: user.id, nickname: user.nickname };
  }
  return null;
}

export function normalizeCategory(rawText: string): string {
  const firstToken = rawText.trim().split(/[\s,\-/]+/)[0];
  return firstToken || rawText.trim();
}

export function categoryCacheKey(category: string): string {
  return category.trim().toLowerCase();
}

function generateToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function handleApiRequest(request: Request, env: ApiEnv): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  if (method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }

  if (method === "GET" && path === "/api/config") {
    return jsonResponse({
      vapidPublicKey: env.vapidPublicKey ?? null,
      inviteEnabled: Boolean(env.inviteCode),
    });
  }

  // 지인 간편 입장: 닉네임 + 초대코드
  if (method === "POST" && path === "/api/auth/join") {
    const body = (await request.json().catch(() => null)) as {
      nickname?: string;
      invite_code?: string;
    } | null;
    const nickname = body?.nickname?.trim() ?? "";
    const inviteCode = body?.invite_code?.trim() ?? "";
    if (!nickname) {
      return jsonResponse({ error: "nickname is required" }, 400);
    }
    if (!env.inviteCode || inviteCode !== env.inviteCode) {
      return jsonResponse({ error: "Invalid invite code" }, 403);
    }
    const created = await env.store.createUser(nickname);
    return jsonResponse(created, 201);
  }

  // 푸시 구독 등록 (홈 화면 앱에서 바로 알림 켤 수 있도록 공개 허용)
  if (method === "POST" && path === "/api/push/subscribe") {
    const body = (await request.json().catch(() => null)) as PushSubscriptionPayload | null;
    if (!body?.endpoint || !body.keys?.p256dh || !body.keys?.auth) {
      return jsonResponse({ error: "Invalid push subscription" }, 400);
    }
    await env.store.savePushSubscription(body);
    return jsonResponse({ ok: true }, 201);
  }

  // 본인 구독 1건으로 테스트 잠금화면 푸시 즉시 발송
  if (method === "POST" && path === "/api/push/test") {
    const body = (await request.json().catch(() => null)) as {
      subscription?: PushSubscriptionPayload;
    } | null;
    const sub = body?.subscription;
    if (!sub?.endpoint || !sub.keys?.p256dh || !sub.keys?.auth) {
      return jsonResponse({ error: "Invalid subscription" }, 400);
    }
    await env.store.savePushSubscription(sub);
    if (env.onSendPush) {
      await env.onSendPush([sub], {
        title: "추천장인 알림 연결 완료",
        body: "새 카테고리 분석이 끝나면 이렇게 잠금화면으로 바로 알려드려요!",
        url: "/",
      });
    }
    return jsonResponse({ ok: true }, 200);
  }

  const actor = await resolveActor(request, env);

  // 목록 조회: 일반 유저는 본인 것만, admin(?all=1)은 전체, 미인증은 기본 owner 공개 목록
  if (method === "GET" && path === "/api/items") {
    const statusParam = url.searchParams.get("status") as WishStatus | null;
    const status = statusParam && VALID_STATUSES.has(statusParam) ? statusParam : undefined;
    const allFlag = url.searchParams.get("all") === "1";
    const scopeUserId =
      actor?.role === "user"
        ? actor.userId
        : actor?.role === "admin" && allFlag
          ? undefined
          : "owner";
    const items = await env.store.listItems(status, scopeUserId);
    return jsonResponse({ items });
  }

  // 상세 조회
  const itemMatch = path.match(/^\/api\/items\/([^/]+)$/);
  if (method === "GET" && itemMatch) {
    const id = decodeURIComponent(itemMatch[1]);
    const found = await env.store.getItem(id);
    if (!found) return jsonResponse({ error: "Not found" }, 404);
    if (actor?.role === "user" && found.ownerId !== actor.userId) {
      return jsonResponse({ error: "Forbidden" }, 403);
    }
    return jsonResponse({ item: found.item, reports: found.reports });
  }

  // 이하 쓰기 요청은 인증 필수
  if (!actor) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }

  if (method === "POST" && path === "/api/items") {
    const body = (await request.json().catch(() => null)) as {
      raw_text?: string;
      constraints?: string[];
    } | null;
    const rawText = body?.raw_text?.trim();
    if (!rawText) return jsonResponse({ error: "raw_text is required" }, 400);
    const constraints = Array.isArray(body?.constraints)
      ? body.constraints.filter((c): c is string => typeof c === "string" && c.trim().length > 0)
      : [];
    const { item, cache_hit } = await env.store.createItem(rawText, constraints, actor.userId);
    if (!cache_hit && env.onDispatchResearch) {
      await env.onDispatchResearch([item]);
    }
    return jsonResponse({ item, cache_hit }, 201);
  }

  if (method === "PATCH" && itemMatch) {
    const id = decodeURIComponent(itemMatch[1]);
    const found = await env.store.getItem(id);
    if (!found) return jsonResponse({ error: "Not found" }, 404);
    if (actor.role === "user" && found.ownerId !== actor.userId) {
      return jsonResponse({ error: "Forbidden" }, 403);
    }
    const body = (await request.json().catch(() => null)) as {
      status?: WishStatus;
      constraints?: string[];
      raw_text?: string;
      trigger_research?: boolean;
    } | null;
    if (!body) return jsonResponse({ error: "Invalid JSON" }, 400);
    if (body.status && !VALID_STATUSES.has(body.status)) {
      return jsonResponse({ error: "Invalid status" }, 400);
    }
    const updated = await env.store.updateItem(id, {
      status: body.status,
      constraints: Array.isArray(body.constraints) ? body.constraints : undefined,
      raw_text: typeof body.raw_text === "string" ? body.raw_text.trim() : undefined,
    });
    if (!updated) return jsonResponse({ error: "Not found" }, 404);
    if (body.trigger_research && env.onDispatchResearch) {
      await env.onDispatchResearch([updated]);
    }
    return jsonResponse({ item: updated }, 200);
  }

  // 워커·iOS 단축어 전용 관리자 엔드포인트
  if (actor.role !== "admin") {
    return jsonResponse({ error: "Forbidden" }, 403);
  }

  if (method === "POST" && path === "/api/sync") {
    const body = (await request.json().catch(() => null)) as {
      items?: Array<{ external_id?: string; raw_text?: string }>;
    } | null;
    if (!body || !Array.isArray(body.items)) {
      return jsonResponse({ error: "Invalid items array" }, 400);
    }
    const entries = body.items
      .filter((e) => typeof e.raw_text === "string" && e.raw_text.trim().length > 0)
      .map((e, idx) => ({
        external_id: (e.external_id && e.external_id.trim()) || `sync-${idx}-${e.raw_text!.trim()}`,
        raw_text: e.raw_text!.trim(),
      }));

    const result = await env.store.upsertFromSync(entries, "owner");
    if (result.created.length > 0 && env.onDispatchResearch) {
      await env.onDispatchResearch(result.created);
    }
    return jsonResponse(result, 200);
  }

  if (method === "POST" && path === "/api/reports") {
    const body = (await request.json().catch(() => null)) as {
      wish_item_id?: string;
      report?: CategoryMasterReport;
      report_markdown?: string;
      diff_summary?: string | null;
    } | null;
    if (!body?.wish_item_id || !body.report || typeof body.report_markdown !== "string") {
      return jsonResponse({ error: "wish_item_id, report, report_markdown are required" }, 400);
    }
    const saved = await env.store.saveReport(
      body.wish_item_id,
      body.report,
      body.report_markdown,
      body.diff_summary ?? null,
    );
    if (!saved) return jsonResponse({ error: "Wish item not found" }, 404);

    if (env.onSendPush) {
      const subs = await env.store.listPushSubscriptions();
      if (subs.length > 0) {
        const modelCount = body.report.subtype_lineups.reduce((acc, s) => acc + s.models.length, 0);
        await env.onSendPush(subs, {
          title: `${body.report.category} 분석 완료`,
          body: `세부 유형 ${body.report.subtypes.length}개 · 인기 모델 ${modelCount}개 비교가 준비되었습니다.`,
          url: `/?item=${encodeURIComponent(body.wish_item_id)}`,
        });
      }
    }
    return jsonResponse({ report: saved }, 201);
  }

  return jsonResponse({ error: "Not found" }, 404);
}

export function createMemoryStore(initialItems: WishItem[] = []): CuratorStore {
  const usersByToken = new Map<string, CuratorUser>();
  const items = new Map<string, { item: WishItem; ownerId: string }>();
  const reportsByItem = new Map<string, StoredReport[]>();
  const sharedCache = new Map<string, SharedCategoryCache>();
  const subscriptions = new Map<string, PushSubscriptionPayload>();
  let seq = 1;

  for (const item of initialItems) {
    items.set(item.id, { item: { ...item, constraints: [...item.constraints] }, ownerId: "owner" });
  }

  const nextId = (prefix: string) => `${prefix}-${seq++}`;

  return {
    async createUser(nickname) {
      const now = new Date().toISOString();
      const user: CuratorUser = { id: nextId("usr"), nickname, created_at: now };
      const token = generateToken();
      usersByToken.set(token, user);
      return { user, token };
    },

    async findUserByToken(token) {
      return usersByToken.get(token) ?? null;
    },

    async listItems(status, userId) {
      const all = Array.from(items.values())
        .filter((entry) => (!userId ? true : entry.ownerId === userId))
        .filter((entry) => (!status ? true : entry.item.status === status))
        .map(({ item }) => {
          const reps = reportsByItem.get(item.id) ?? [];
          const latest = reps[0];
          return {
            ...item,
            latest_report: latest?.report ?? item.latest_report ?? null,
            latest_version: latest?.version ?? item.latest_version ?? 0,
          };
        });
      return all.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    },

    async getItem(id) {
      const entry = items.get(id);
      if (!entry) return null;
      const reps = [...(reportsByItem.get(id) ?? [])];
      return {
        item: {
          ...entry.item,
          latest_report: reps[0]?.report ?? entry.item.latest_report ?? null,
          latest_version: reps[0]?.version ?? entry.item.latest_version ?? 0,
        },
        ownerId: entry.ownerId,
        reports: reps,
      };
    },

    async upsertFromSync(entries, userId = "owner") {
      const now = new Date().toISOString();
      const created: WishItem[] = [];
      const updated: WishItem[] = [];
      const archived: WishItem[] = [];
      const incomingExtIds = new Set(entries.map((e) => e.external_id));

      for (const entry of entries) {
        const existingEntry = Array.from(items.values()).find(
          (v) => v.ownerId === userId && v.item.external_id === entry.external_id,
        );
        if (!existingEntry) {
          const category = normalizeCategory(entry.raw_text);
          const cached = sharedCache.get(categoryCacheKey(category));
          const newItem: WishItem = {
            id: nextId("wish"),
            external_id: entry.external_id,
            raw_text: entry.raw_text,
            normalized_category: category,
            constraints: [],
            status: "active",
            last_researched_at: cached ? cached.updated_at : null,
            last_reminded_at: null,
            created_at: now,
            updated_at: now,
            latest_version: cached ? cached.version : 0,
            latest_report: cached ? cached.report : null,
          };
          items.set(newItem.id, { item: newItem, ownerId: userId });
          created.push(newItem);
        } else if (existingEntry.item.raw_text !== entry.raw_text || existingEntry.item.status === "archived") {
          existingEntry.item.raw_text = entry.raw_text;
          existingEntry.item.normalized_category = normalizeCategory(entry.raw_text);
          if (existingEntry.item.status === "archived") existingEntry.item.status = "active";
          existingEntry.item.updated_at = now;
          updated.push(existingEntry.item);
        }
      }

      for (const { item, ownerId } of items.values()) {
        if (ownerId === userId && item.external_id && !incomingExtIds.has(item.external_id) && item.status === "active") {
          item.status = "archived";
          item.updated_at = now;
          archived.push({ ...item });
        }
      }

      return { created, updated, archived };
    },

    async createItem(rawText, constraints = [], userId = "owner") {
      const now = new Date().toISOString();
      const category = normalizeCategory(rawText);
      const cached = sharedCache.get(categoryCacheKey(category)) ?? null;
      const newItem: WishItem = {
        id: nextId("wish"),
        external_id: null,
        raw_text: rawText,
        normalized_category: category,
        constraints: [...constraints],
        status: "active",
        last_researched_at: cached ? cached.updated_at : null,
        last_reminded_at: null,
        created_at: now,
        updated_at: now,
        latest_version: cached ? cached.version : 0,
        latest_report: cached ? cached.report : null,
      };
      items.set(newItem.id, { item: newItem, ownerId: userId });
      if (cached) {
        reportsByItem.set(newItem.id, [
          {
            id: nextId("rep"),
            wish_item_id: newItem.id,
            version: cached.version,
            report: cached.report,
            report_markdown: cached.report_markdown,
            diff_summary: "공용 카테고리 캐시 연결",
            created_at: cached.updated_at,
          },
        ]);
      }
      return { item: newItem, cache_hit: Boolean(cached) };
    },

    async updateItem(id, patch) {
      const entry = items.get(id);
      if (!entry) return null;
      if (patch.status) entry.item.status = patch.status;
      if (patch.constraints) entry.item.constraints = [...patch.constraints];
      if (patch.raw_text) {
        entry.item.raw_text = patch.raw_text;
        entry.item.normalized_category = normalizeCategory(patch.raw_text);
      }
      entry.item.updated_at = new Date().toISOString();
      return { ...entry.item };
    },

    async saveReport(wishItemId, report, reportMarkdown, diffSummary = null) {
      const entry = items.get(wishItemId);
      if (!entry) return null;
      const now = new Date().toISOString();
      const list = reportsByItem.get(wishItemId) ?? [];
      const nextVersion = (list[0]?.version ?? 0) + 1;
      const stored: StoredReport = {
        id: nextId("rep"),
        wish_item_id: wishItemId,
        version: nextVersion,
        report,
        report_markdown: reportMarkdown,
        diff_summary: diffSummary,
        created_at: now,
      };
      reportsByItem.set(wishItemId, [stored, ...list]);
      entry.item.normalized_category = report.category || entry.item.normalized_category;
      entry.item.last_researched_at = now;
      entry.item.updated_at = now;
      entry.item.latest_report = report;
      entry.item.latest_version = nextVersion;

      // 공용 카테고리 캐시 갱신 (raw_text 정규화 키 + report.category 키 모두 매칭)
      const keys = new Set([
        categoryCacheKey(entry.item.normalized_category),
        categoryCacheKey(report.category || entry.item.normalized_category),
      ]);
      for (const k of keys) {
        sharedCache.set(k, {
          category_key: k,
          report,
          report_markdown: reportMarkdown,
          version: nextVersion,
          updated_at: now,
        });
      }
      return stored;
    },

    async getSharedCategoryReport(categoryKey) {
      return sharedCache.get(categoryCacheKey(categoryKey)) ?? null;
    },

    async savePushSubscription(sub) {
      subscriptions.set(sub.endpoint, sub);
    },

    async listPushSubscriptions() {
      return Array.from(subscriptions.values());
    },
  };
}
