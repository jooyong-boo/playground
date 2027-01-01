-- Phase 2: 지인 소규모 공유 (users + wish_items.user_id + 공용 카테고리 리포트 캐시)

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    nickname TEXT NOT NULL,
    token TEXT UNIQUE NOT NULL,
    created_at TEXT NOT NULL
);

ALTER TABLE wish_items ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner';

CREATE INDEX IF NOT EXISTS idx_wish_items_user
    ON wish_items (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS category_reports (
    category_key TEXT PRIMARY KEY,
    report_json TEXT NOT NULL,
    report_markdown TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
);

-- 기존 분석된 리포트를 공용 캐시로 백필
INSERT OR IGNORE INTO category_reports (category_key, report_json, report_markdown, version, updated_at)
SELECT
    LOWER(TRIM(COALESCE(w.normalized_category, w.raw_text))) AS category_key,
    r.report_json,
    r.report_markdown,
    r.version,
    r.created_at
FROM research_reports r
JOIN wish_items w ON w.id = r.wish_item_id
WHERE r.id IN (
    SELECT r2.id FROM research_reports r2
    WHERE r2.wish_item_id = r.wish_item_id
    ORDER BY r2.version DESC
    LIMIT 1
);
