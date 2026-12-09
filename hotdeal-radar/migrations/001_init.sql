-- 모든 시각은 UTC ISO-8601 문자열(…Z), KRW 금액은 정수.
CREATE TABLE sources (
  id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  interval_seconds INTEGER NOT NULL,
  etag TEXT,
  last_modified TEXT,
  baselined_at TEXT,
  last_success_at TEXT,
  fail_count INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'idle',
  last_error TEXT,
  next_run_at TEXT
);

CREATE TABLE posts (
  id INTEGER PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES sources(id),
  external_id TEXT NOT NULL,
  canonical_url TEXT,
  original_url TEXT,
  purchase_url TEXT,
  title TEXT NOT NULL,
  raw_price_text TEXT,
  published_at TEXT,
  discovered_at TEXT NOT NULL,
  content_hash TEXT,
  status TEXT NOT NULL
);
CREATE UNIQUE INDEX posts_source_external ON posts(source_id, external_id);
CREATE INDEX posts_canonical_url ON posts(canonical_url);

CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  product_key TEXT NOT NULL,
  brand TEXT,
  model TEXT,
  variant TEXT,
  condition TEXT NOT NULL,
  origin TEXT NOT NULL,
  unit_quantity INTEGER NOT NULL DEFAULT 1,
  capacity TEXT,
  category TEXT
);
CREATE UNIQUE INDEX products_key ON products(product_key);

CREATE TABLE deals (
  id INTEGER PRIMARY KEY,
  product_id INTEGER REFERENCES products(id),
  post_id INTEGER NOT NULL REFERENCES posts(id),
  merchant TEXT,
  purchase_url TEXT,
  availability TEXT NOT NULL,
  discovered_at TEXT NOT NULL,
  verified_at TEXT,
  score INTEGER,
  track TEXT,
  status TEXT NOT NULL
);
CREATE INDEX deals_product ON deals(product_id, discovered_at);

CREATE TABLE evidence (
  id INTEGER PRIMARY KEY,
  deal_id INTEGER NOT NULL REFERENCES deals(id),
  kind TEXT NOT NULL,
  source_url TEXT,
  observed_at TEXT NOT NULL,
  confidence REAL,
  excerpt TEXT,
  structured_value TEXT
);

CREATE TABLE price_observations (
  id INTEGER PRIMARY KEY,
  deal_id INTEGER REFERENCES deals(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  currency TEXT NOT NULL DEFAULT 'KRW',
  payable_amount INTEGER NOT NULL CHECK (payable_amount > 0),
  landed_amount INTEGER,
  shipping INTEGER,
  cashback INTEGER,
  conditions TEXT,
  observed_at TEXT NOT NULL,
  evidence_id INTEGER REFERENCES evidence(id)
);
CREATE INDEX price_observations_product_time ON price_observations(product_id, observed_at);

CREATE TABLE evaluations (
  id INTEGER PRIMARY KEY,
  deal_id INTEGER NOT NULL REFERENCES deals(id),
  rules_version TEXT NOT NULL,
  model_id TEXT,
  score INTEGER,
  decision TEXT NOT NULL,
  reasons TEXT NOT NULL,
  evidence_ids TEXT,
  evaluated_at TEXT NOT NULL
);

CREATE TABLE jobs (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL,
  entity_id INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',
  priority INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until TEXT,
  next_attempt_at TEXT NOT NULL,
  last_error TEXT
);
CREATE UNIQUE INDEX jobs_type_entity ON jobs(type, entity_id);
CREATE INDEX jobs_ready ON jobs(state, next_attempt_at, priority);

CREATE TABLE notification_outbox (
  id INTEGER PRIMARY KEY,
  deal_id INTEGER NOT NULL REFERENCES deals(id),
  product_id INTEGER REFERENCES products(id),
  reason TEXT NOT NULL,
  payable_amount INTEGER,
  idempotency_key TEXT NOT NULL,
  message TEXT NOT NULL,
  state TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  telegram_message_id INTEGER,
  created_at TEXT NOT NULL,
  sent_at TEXT,
  last_error TEXT
);
CREATE UNIQUE INDEX outbox_idempotency_key ON notification_outbox(idempotency_key);
CREATE INDEX outbox_state ON notification_outbox(state, created_at);
CREATE INDEX outbox_product ON notification_outbox(product_id, id);

CREATE TABLE ai_usage (
  id INTEGER PRIMARY KEY,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens INTEGER,
  output_tokens INTEGER,
  reserved_cost TEXT,
  actual_cost TEXT,
  created_at TEXT NOT NULL
);
