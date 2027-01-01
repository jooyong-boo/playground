-- 추천장인 (Wish Curator) D1 초기 스키마
CREATE TABLE IF NOT EXISTS user_preferences (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    profile_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wish_items (
    id TEXT PRIMARY KEY,
    external_id TEXT UNIQUE,
    raw_text TEXT NOT NULL,
    normalized_category TEXT,
    constraints_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'active', -- active | snoozed | purchased | archived
    last_researched_at TEXT,
    last_reminded_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS research_reports (
    id TEXT PRIMARY KEY,
    wish_item_id TEXT NOT NULL REFERENCES wish_items(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    report_json TEXT NOT NULL,
    report_markdown TEXT NOT NULL,
    diff_summary TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reports_item_version
    ON research_reports (wish_item_id, version DESC);

CREATE TABLE IF NOT EXISTS push_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    endpoint TEXT UNIQUE NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at TEXT NOT NULL
);
