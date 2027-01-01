import type {
  CategoryMasterReport,
  StoredReport,
  WishItem,
  WishStatus,
} from "../types/curator";
import { categoryCacheKey, normalizeCategory } from "./router";
import type { CuratorStore, CuratorUser, SharedCategoryCache } from "./router";

interface WishRow {
  id: string;
  user_id?: string | null;
  external_id: string | null;
  raw_text: string;
  normalized_category: string | null;
  constraints_json: string;
  status: WishStatus;
  last_researched_at: string | null;
  last_reminded_at: string | null;
  created_at: string;
  updated_at: string;
  latest_report_json?: string | null;
  latest_version?: number | null;
}

interface ReportRow {
  id: string;
  wish_item_id: string;
  version: number;
  report_json: string;
  report_markdown: string;
  diff_summary: string | null;
  created_at: string;
}

interface SharedRow {
  category_key: string;
  report_json: string;
  report_markdown: string;
  version: number;
  updated_at: string;
}

function rowToWishItem(row: WishRow): WishItem {
  return {
    id: row.id,
    external_id: row.external_id,
    raw_text: row.raw_text,
    normalized_category: row.normalized_category || row.raw_text,
    constraints: JSON.parse(row.constraints_json || "[]") as string[],
    status: row.status,
    last_researched_at: row.last_researched_at,
    last_reminded_at: row.last_reminded_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
    latest_report: row.latest_report_json
      ? (JSON.parse(row.latest_report_json) as CategoryMasterReport)
      : null,
    latest_version: row.latest_version ?? 0,
  };
}

function rowToReport(row: ReportRow): StoredReport {
  return {
    id: row.id,
    wish_item_id: row.wish_item_id,
    version: row.version,
    report: JSON.parse(row.report_json) as CategoryMasterReport,
    report_markdown: row.report_markdown,
    diff_summary: row.diff_summary,
    created_at: row.created_at,
  };
}

function generateToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function createD1Store(db: D1Database): CuratorStore {
  async function getShared(categoryKey: string): Promise<SharedCategoryCache | null> {
    const key = categoryCacheKey(categoryKey);
    const row = await db
      .prepare("SELECT * FROM category_reports WHERE category_key = ?")
      .bind(key)
      .first<SharedRow>();
    if (!row) return null;
    return {
      category_key: row.category_key,
      report: JSON.parse(row.report_json) as CategoryMasterReport,
      report_markdown: row.report_markdown,
      version: row.version,
      updated_at: row.updated_at,
    };
  }

  return {
    async createUser(nickname) {
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      const token = generateToken();
      await db
        .prepare("INSERT INTO users (id, nickname, token, created_at) VALUES (?, ?, ?, ?)")
        .bind(id, nickname, token, now)
        .run();
      return { user: { id, nickname, created_at: now }, token };
    },

    async findUserByToken(token) {
      const row = await db
        .prepare("SELECT id, nickname, created_at FROM users WHERE token = ?")
        .bind(token)
        .first<CuratorUser>();
      return row ?? null;
    },

    async listItems(status, userId) {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (userId) {
        clauses.push("w.user_id = ?");
        params.push(userId);
      }
      if (status) {
        clauses.push("w.status = ?");
        params.push(status);
      }
      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
      const sql = `
        SELECT w.*,
          COALESCE(
            (SELECT r.report_json FROM research_reports r WHERE r.wish_item_id = w.id ORDER BY r.version DESC LIMIT 1),
            (SELECT c.report_json FROM category_reports c WHERE c.category_key = LOWER(TRIM(COALESCE(w.normalized_category, w.raw_text))) LIMIT 1)
          ) AS latest_report_json,
          COALESCE(
            (SELECT r.version FROM research_reports r WHERE r.wish_item_id = w.id ORDER BY r.version DESC LIMIT 1),
            (SELECT c.version FROM category_reports c WHERE c.category_key = LOWER(TRIM(COALESCE(w.normalized_category, w.raw_text))) LIMIT 1)
          ) AS latest_version
        FROM wish_items w
        ${whereSql}
        ORDER BY w.updated_at DESC
      `;
      const stmt = params.length > 0 ? db.prepare(sql).bind(...params) : db.prepare(sql);
      const { results } = await stmt.all<WishRow>();
      return (results ?? []).map(rowToWishItem);
    },

    async getItem(id) {
      const row = await db.prepare("SELECT * FROM wish_items WHERE id = ?").bind(id).first<WishRow>();
      if (!row) return null;
      const { results } = await db
        .prepare("SELECT * FROM research_reports WHERE wish_item_id = ? ORDER BY version DESC")
        .bind(id)
        .all<ReportRow>();
      const reports = (results ?? []).map(rowToReport);
      const item = rowToWishItem(row);
      if (reports.length > 0) {
        item.latest_report = reports[0].report;
        item.latest_version = reports[0].version;
      } else {
        const shared = await getShared(item.normalized_category);
        if (shared) {
          item.latest_report = shared.report;
          item.latest_version = shared.version;
        }
      }
      return { item, ownerId: row.user_id || "owner", reports };
    },

    async upsertFromSync(entries, userId = "owner") {
      const now = new Date().toISOString();
      const created: WishItem[] = [];
      const updated: WishItem[] = [];
      const archived: WishItem[] = [];
      const incomingIds = new Set(entries.map((e) => e.external_id));

      for (const entry of entries) {
        const existing = await db
          .prepare("SELECT * FROM wish_items WHERE external_id = ? AND user_id = ?")
          .bind(entry.external_id, userId)
          .first<WishRow>();

        if (!existing) {
          const id = crypto.randomUUID();
          const category = normalizeCategory(entry.raw_text);
          const shared = await getShared(category);
          await db
            .prepare(
              `INSERT INTO wish_items (id, user_id, external_id, raw_text, normalized_category, constraints_json, status, last_researched_at, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, '[]', 'active', ?, ?, ?)`,
            )
            .bind(id, userId, entry.external_id, entry.raw_text, category, shared?.updated_at ?? null, now, now)
            .run();
          created.push({
            id,
            external_id: entry.external_id,
            raw_text: entry.raw_text,
            normalized_category: category,
            constraints: [],
            status: "active",
            last_researched_at: shared?.updated_at ?? null,
            last_reminded_at: null,
            created_at: now,
            updated_at: now,
            latest_version: shared?.version ?? 0,
            latest_report: shared?.report ?? null,
          });
        } else if (existing.raw_text !== entry.raw_text || existing.status === "archived") {
          const category = normalizeCategory(entry.raw_text);
          const nextStatus: WishStatus = existing.status === "archived" ? "active" : existing.status;
          await db
            .prepare("UPDATE wish_items SET raw_text = ?, normalized_category = ?, status = ?, updated_at = ? WHERE id = ?")
            .bind(entry.raw_text, category, nextStatus, now, existing.id)
            .run();
          updated.push({
            ...rowToWishItem(existing),
            raw_text: entry.raw_text,
            normalized_category: category,
            status: nextStatus,
            updated_at: now,
          });
        }
      }

      const { results: activeSynced } = await db
        .prepare("SELECT * FROM wish_items WHERE external_id IS NOT NULL AND user_id = ? AND status = 'active'")
        .bind(userId)
        .all<WishRow>();
      for (const row of activeSynced ?? []) {
        if (row.external_id && !incomingIds.has(row.external_id)) {
          await db
            .prepare("UPDATE wish_items SET status = 'archived', updated_at = ? WHERE id = ?")
            .bind(now, row.id)
            .run();
          archived.push({ ...rowToWishItem(row), status: "archived", updated_at: now });
        }
      }

      return { created, updated, archived };
    },

    async createItem(rawText, constraints = [], userId = "owner") {
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      const category = normalizeCategory(rawText);
      const shared = await getShared(category);
      await db
        .prepare(
          `INSERT INTO wish_items (id, user_id, external_id, raw_text, normalized_category, constraints_json, status, last_researched_at, created_at, updated_at)
           VALUES (?, ?, NULL, ?, ?, ?, 'active', ?, ?, ?)`,
        )
        .bind(id, userId, rawText, category, JSON.stringify(constraints), shared?.updated_at ?? null, now, now)
        .run();
      return {
        item: {
          id,
          external_id: null,
          raw_text: rawText,
          normalized_category: category,
          constraints,
          status: "active",
          last_researched_at: shared?.updated_at ?? null,
          last_reminded_at: null,
          created_at: now,
          updated_at: now,
          latest_version: shared?.version ?? 0,
          latest_report: shared?.report ?? null,
        },
        cache_hit: Boolean(shared),
      };
    },

    async updateItem(id, patch) {
      const existing = await db.prepare("SELECT * FROM wish_items WHERE id = ?").bind(id).first<WishRow>();
      if (!existing) return null;
      const now = new Date().toISOString();
      const nextStatus = patch.status ?? existing.status;
      const nextConstraints = patch.constraints ? JSON.stringify(patch.constraints) : existing.constraints_json;
      const nextRaw = patch.raw_text ?? existing.raw_text;
      const nextCat = patch.raw_text ? normalizeCategory(patch.raw_text) : existing.normalized_category;

      await db
        .prepare(
          "UPDATE wish_items SET status = ?, constraints_json = ?, raw_text = ?, normalized_category = ?, updated_at = ? WHERE id = ?",
        )
        .bind(nextStatus, nextConstraints, nextRaw, nextCat, now, id)
        .run();

      return rowToWishItem({
        ...existing,
        status: nextStatus,
        constraints_json: nextConstraints,
        raw_text: nextRaw,
        normalized_category: nextCat,
        updated_at: now,
      });
    },

    async saveReport(wishItemId, report, reportMarkdown, diffSummary = null) {
      const existing = await db
        .prepare("SELECT id, normalized_category, raw_text FROM wish_items WHERE id = ?")
        .bind(wishItemId)
        .first<{ id: string; normalized_category: string | null; raw_text: string }>();
      if (!existing) return null;
      const now = new Date().toISOString();
      const verRow = await db
        .prepare("SELECT MAX(version) AS max_ver FROM research_reports WHERE wish_item_id = ?")
        .bind(wishItemId)
        .first<{ max_ver: number | null }>();
      const version = (verRow?.max_ver ?? 0) + 1;
      const id = crypto.randomUUID();
      const reportJson = JSON.stringify(report);

      await db
        .prepare(
          `INSERT INTO research_reports (id, wish_item_id, version, report_json, report_markdown, diff_summary, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, wishItemId, version, reportJson, reportMarkdown, diffSummary, now)
        .run();

      await db
        .prepare("UPDATE wish_items SET normalized_category = ?, last_researched_at = ?, updated_at = ? WHERE id = ?")
        .bind(report.category, now, now, wishItemId)
        .run();

      // 공용 카테고리 캐시에도 저장
      const keys = new Set([
        categoryCacheKey(existing.normalized_category || existing.raw_text),
        categoryCacheKey(report.category || existing.raw_text),
      ]);
      for (const k of keys) {
        await db
          .prepare(
            `INSERT INTO category_reports (category_key, report_json, report_markdown, version, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(category_key) DO UPDATE SET
               report_json = excluded.report_json,
               report_markdown = excluded.report_markdown,
               version = excluded.version,
               updated_at = excluded.updated_at`,
          )
          .bind(k, reportJson, reportMarkdown, version, now)
          .run();
      }

      return {
        id,
        wish_item_id: wishItemId,
        version,
        report,
        report_markdown: reportMarkdown,
        diff_summary: diffSummary,
        created_at: now,
      };
    },

    getSharedCategoryReport: getShared,

    async savePushSubscription(sub) {
      const now = new Date().toISOString();
      await db
        .prepare(
          `INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth`,
        )
        .bind(sub.endpoint, sub.keys.p256dh, sub.keys.auth, now)
        .run();
    },

    async listPushSubscriptions() {
      const { results } = await db
        .prepare("SELECT endpoint, p256dh, auth FROM push_subscriptions")
        .all<{ endpoint: string; p256dh: string; auth: string }>();
      return (results ?? []).map((r) => ({
        endpoint: r.endpoint,
        keys: { p256dh: r.p256dh, auth: r.auth },
      }));
    },
  };
}
