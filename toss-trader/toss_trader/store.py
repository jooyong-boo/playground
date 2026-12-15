"""SQLite 저장소: 관심종목·태그·알림·규칙·한도·주문 시도·OAuth."""
import json
import sqlite3
import time
from decimal import Decimal
from pathlib import Path
from typing import Any

SCHEMA = """
CREATE TABLE IF NOT EXISTS watchlist (
    symbol TEXT PRIMARY KEY, name TEXT, target_price TEXT, memo TEXT, created_at REAL
);
CREATE TABLE IF NOT EXISTS tags (
    symbol TEXT, tag TEXT, PRIMARY KEY (symbol, tag)
);
CREATE TABLE IF NOT EXISTS alerts (
    id INTEGER PRIMARY KEY, symbol TEXT NOT NULL, op TEXT NOT NULL CHECK (op IN ('<=', '>=')),
    price TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, source TEXT NOT NULL DEFAULT 'manual'
);
CREATE TABLE IF NOT EXISTS rules (
    id INTEGER PRIMARY KEY, symbol TEXT NOT NULL, op TEXT NOT NULL CHECK (op IN ('<=', '>=')),
    price TEXT NOT NULL, side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
    amount_krw TEXT, quantity TEXT, repeat INTEGER NOT NULL DEFAULT 0, last_fired_date TEXT,
    state TEXT NOT NULL CHECK (state IN ('pending', 'active', 'fired', 'off')), created_at REAL
);
CREATE TABLE IF NOT EXISTS limits (
    name TEXT PRIMARY KEY, value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY, client_order_id TEXT UNIQUE, source TEXT NOT NULL, symbol TEXT NOT NULL,
    side TEXT NOT NULL, intent_json TEXT NOT NULL, est_krw TEXT,
    state TEXT NOT NULL CHECK (state IN ('awaiting_confirm', 'submitting', 'submitted', 'unknown',
                                         'blocked', 'rejected', 'cancelled', 'expired')),
    reason TEXT, toss_order_id TEXT, created_at REAL NOT NULL, updated_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY, value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_positions (
    symbol TEXT PRIMARY KEY, quantity TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS candidates (
    id INTEGER PRIMARY KEY, symbol TEXT NOT NULL, reason TEXT,
    status TEXT NOT NULL CHECK (status IN ('candidate', 'approved', 'rejected')), created_at REAL, decided_at REAL
);
CREATE TABLE IF NOT EXISTS agent_runs (
    market TEXT, slot TEXT, started_at REAL, PRIMARY KEY (market, slot)
);
CREATE TABLE IF NOT EXISTS oauth (
    kind TEXT, key TEXT, value_json TEXT NOT NULL, expires_at REAL, PRIMARY KEY (kind, key)
);
"""


class Store:
    def __init__(self, path: str):
        if path != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(SCHEMA)
        self._migrate()

    def _migrate(self) -> None:
        """1단계 DB 에 2단계 열을 더한다. 기존·대화로 넣은 관심종목은 매수 범위(approved)다."""
        for table, column in (("watchlist", "status TEXT NOT NULL DEFAULT 'approved'"),
                              ("orders", "credited_qty TEXT NOT NULL DEFAULT '0'"), ("orders", "broker_state TEXT")):
            try:
                self.db.execute(f"ALTER TABLE {table} ADD COLUMN {column}")
            except sqlite3.OperationalError as exc:
                if "duplicate column" not in str(exc):
                    raise

    def _rows(self, sql: str, args: tuple = ()) -> list[dict]:
        return [dict(r) for r in self.db.execute(sql, args).fetchall()]

    def _one(self, sql: str, args: tuple = ()) -> dict | None:
        row = self.db.execute(sql, args).fetchone()
        return dict(row) if row else None

    # 관심종목 · 태그
    def watch_upsert(self, symbol: str, name: str | None, target_price: str | None, memo: str | None) -> None:
        self.db.execute(
            "INSERT INTO watchlist(symbol, name, target_price, memo, created_at) VALUES (?, ?, ?, ?, ?) "
            "ON CONFLICT(symbol) DO UPDATE SET name=COALESCE(excluded.name, name), "
            "target_price=excluded.target_price, memo=COALESCE(excluded.memo, memo)",
            (symbol, name, target_price, memo, time.time()),
        )

    def watch_get(self, symbol: str) -> dict | None:
        return self._one("SELECT * FROM watchlist WHERE symbol=?", (symbol,))

    def watch_list(self) -> list[dict]:
        return self._rows("SELECT * FROM watchlist ORDER BY created_at")

    def watch_remove(self, symbol: str) -> bool:
        return self.db.execute("DELETE FROM watchlist WHERE symbol=?", (symbol,)).rowcount > 0

    def tags_set(self, symbol: str, tags: list[str]) -> None:
        self.db.execute("DELETE FROM tags WHERE symbol=?", (symbol,))
        self.db.executemany("INSERT INTO tags(symbol, tag) VALUES (?, ?)", [(symbol, t) for t in dict.fromkeys(tags) if t])

    def tags_all(self) -> dict[str, list[str]]:
        out: dict[str, list[str]] = {}
        for r in self._rows("SELECT symbol, tag FROM tags ORDER BY tag"):
            out.setdefault(r["symbol"], []).append(r["tag"])
        return out

    # 알림
    def alert_add(self, symbol: str, op: str, price: str, source: str = "manual") -> int:
        return self.db.execute(
            "INSERT INTO alerts(symbol, op, price, source) VALUES (?, ?, ?, ?)", (symbol, op, price, source)
        ).lastrowid

    def alert_list(self, active_only: bool = False) -> list[dict]:
        where = "WHERE active=1" if active_only else ""
        return self._rows(f"SELECT * FROM alerts {where} ORDER BY id")

    def alert_remove(self, alert_id: int) -> bool:
        return self.db.execute("DELETE FROM alerts WHERE id=?", (alert_id,)).rowcount > 0

    def alert_deactivate(self, alert_id: int) -> None:
        self.db.execute("UPDATE alerts SET active=0 WHERE id=?", (alert_id,))

    def target_alert_set(self, symbol: str, price: str | None) -> None:
        """관심 매수가 = 같은 가격의 '이하' 알림(source='target'). 종목당 하나."""
        self.db.execute("DELETE FROM alerts WHERE symbol=? AND source='target'", (symbol,))
        if price is not None:
            self.alert_add(symbol, "<=", price, source="target")

    # 규칙
    def rule_add(self, **fields: Any) -> int:
        cols = ", ".join(fields)
        marks = ", ".join("?" for _ in fields)
        return self.db.execute(
            f"INSERT INTO rules({cols}, state, created_at) VALUES ({marks}, 'pending', ?)", (*fields.values(), time.time())
        ).lastrowid

    def rule_get(self, rule_id: int) -> dict | None:
        return self._one("SELECT * FROM rules WHERE id=?", (rule_id,))

    def rule_list(self, state: str | None = None) -> list[dict]:
        if state:
            return self._rows("SELECT * FROM rules WHERE state=? ORDER BY id", (state,))
        return self._rows("SELECT * FROM rules ORDER BY id")

    def rule_set_state(self, rule_id: int, state: str, from_states: tuple[str, ...] | None = None) -> bool:
        """상태를 바꾼다. from_states 를 주면 그 상태일 때만 바꾸고, 바꿨는지 돌려준다(중복 처리 방지)."""
        if from_states:
            marks = ", ".join("?" for _ in from_states)
            sql = f"UPDATE rules SET state=? WHERE id=? AND state IN ({marks})"
            return self.db.execute(sql, (state, rule_id, *from_states)).rowcount > 0
        return self.db.execute("UPDATE rules SET state=? WHERE id=?", (state, rule_id)).rowcount > 0

    def rule_mark_fired_today(self, rule_id: int, day: str) -> bool:
        return self.db.execute(
            "UPDATE rules SET last_fired_date=? WHERE id=? AND (last_fired_date IS NULL OR last_fired_date<>?)",
            (day, rule_id, day),
        ).rowcount > 0

    # 한도
    def limits(self) -> dict[str, str]:
        return {r["name"]: r["value"] for r in self._rows("SELECT name, value FROM limits")}

    def limit_set(self, name: str, value: str) -> None:
        self.db.execute("INSERT INTO limits(name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value=excluded.value", (name, value))

    # 주문 시도
    def order_add(self, source: str, symbol: str, side: str, intent: dict, est_krw: str, state: str, reason: str | None = None) -> int:
        now = time.time()
        return self.db.execute(
            "INSERT INTO orders(source, symbol, side, intent_json, est_krw, state, reason, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (source, symbol, side, json.dumps(intent), est_krw, state, reason, now, now),
        ).lastrowid

    def order_get(self, order_id: int) -> dict | None:
        return self._one("SELECT * FROM orders WHERE id=?", (order_id,))

    def order_update(self, order_id: int, from_states: tuple[str, ...] | None = None, **fields: Any) -> bool:
        sets = ", ".join(f"{k}=?" for k in fields)
        sql = f"UPDATE orders SET {sets}, updated_at=? WHERE id=?"
        args: tuple = (*fields.values(), time.time(), order_id)
        if from_states:
            sql += f" AND state IN ({', '.join('?' for _ in from_states)})"
            args = (*args, *from_states)
        return self.db.execute(sql, args).rowcount > 0

    def orders_since(self, since: float, states: tuple[str, ...]) -> list[dict]:
        marks = ", ".join("?" for _ in states)
        return self._rows(f"SELECT * FROM orders WHERE created_at>=? AND state IN ({marks})", (since, *states))

    # AI 에이전트: 설정·AI 몫 장부·후보·라운드 기록
    def setting_get(self, key: str) -> str | None:
        row = self._one("SELECT value FROM settings WHERE key=?", (key,))
        return row["value"] if row else None

    def setting_set(self, key: str, value: str) -> None:
        self.db.execute("INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, value))

    def flag(self, key: str) -> bool:
        return self.setting_get(key) == "1"

    def ai_qty(self, symbol: str) -> Decimal:
        row = self._one("SELECT quantity FROM ai_positions WHERE symbol=?", (symbol,))
        return Decimal(row["quantity"]) if row else Decimal(0)

    def ai_positions(self) -> dict[str, Decimal]:
        return {r["symbol"]: Decimal(r["quantity"]) for r in self._rows("SELECT * FROM ai_positions") if Decimal(r["quantity"])}

    def _ai_set(self, symbol: str, quantity: Decimal) -> None:
        self.db.execute("INSERT INTO ai_positions(symbol, quantity) VALUES (?, ?) ON CONFLICT(symbol) DO UPDATE SET quantity=excluded.quantity",
                        (symbol, format(max(quantity, Decimal(0)), "f")))

    def ai_add(self, symbol: str, delta: Decimal) -> None:
        self._ai_set(symbol, self.ai_qty(symbol) + delta)

    def ai_clamp(self, held: dict[str, Decimal], symbols: set[str]) -> None:
        """AI 몫을 실제 보유 이하로 줄인다(직접 판 수량은 AI 몫에서도 빠진 것으로 본다). symbols: 이번 시장의 종목만."""
        for symbol, quantity in self.ai_positions().items():
            if symbol in symbols and quantity > held.get(symbol, Decimal(0)):
                self._ai_set(symbol, held.get(symbol, Decimal(0)))

    def ai_credit(self, order_id: int, filled: Decimal, broker_state: str) -> None:
        """누적 체결 수량(filled)에서 아직 반영하지 않은 만큼만 AI 몫에 더하거나 뺀다. 한 트랜잭션이라 중간 실패 시 둘 다 그대로다."""
        self.db.execute("BEGIN IMMEDIATE")
        try:
            row = self.order_get(order_id)
            credited = Decimal(row["credited_qty"] or 0)
            ordered = Decimal(json.loads(row["intent_json"])["quantity"])
            if filled < credited or filled > ordered:
                raise ValueError(f"체결 수량이 이상하다: 주문 {order_id} 누적 {filled} (반영 {credited}, 주문 {ordered})")
            delta = filled - credited
            if delta:
                self.ai_add(row["symbol"], delta if row["side"] == "BUY" else -delta)
            self.db.execute("UPDATE orders SET credited_qty=?, broker_state=?, updated_at=? WHERE id=?",
                            (format(filled, "f"), broker_state, time.time(), order_id))
            self.db.execute("COMMIT")
        except BaseException:
            self.db.execute("ROLLBACK")
            raise

    def ai_orders(self, limit: int | None = None) -> list[dict]:
        sql = "SELECT * FROM orders WHERE source='ai' ORDER BY id DESC" + (f" LIMIT {int(limit)}" if limit else "")
        return self._rows(sql)

    def candidate_add(self, symbol: str, reason: str, now: float) -> int:
        """후보는 관심종목에 승인 대기로 넣는다(이미 있으면 그 상태를 건드리지 않는다)."""
        # 메모에 AI 이유를 넣지 않는다: stock_context 로 다음 판단에 되먹여지지 않게.
        self.db.execute("INSERT OR IGNORE INTO watchlist(symbol, created_at, status) VALUES (?, ?, 'candidate')", (symbol, now))
        return self.db.execute("INSERT INTO candidates(symbol, reason, status, created_at) VALUES (?, ?, 'candidate', ?)",
                               (symbol, reason, now)).lastrowid

    def candidate_get(self, candidate_id: int) -> dict | None:
        return self._one("SELECT * FROM candidates WHERE id=?", (candidate_id,))

    def candidate_recent(self, symbol: str, since: float) -> bool:
        """대기 중이거나 since 뒤에 거절한 후보가 있는지(다시 올리지 않는다)."""
        return self._one("SELECT 1 FROM candidates WHERE symbol=? AND (status='candidate' OR (status='rejected' AND decided_at>=?))",
                         (symbol, since)) is not None

    def candidate_decide(self, candidate_id: int, approve: bool, now: float) -> bool:
        """대기 중인 후보만 한 번 처리한다. 승인하면 매수 범위(approved), 거절하면 관심종목에서 뺀다."""
        status = "approved" if approve else "rejected"
        if not self.db.execute("UPDATE candidates SET status=?, decided_at=? WHERE id=? AND status='candidate'",
                               (status, now, candidate_id)).rowcount:
            return False
        symbol = self.candidate_get(candidate_id)["symbol"]
        if approve:
            self.db.execute("UPDATE watchlist SET status='approved' WHERE symbol=?", (symbol,))
        else:
            self.db.execute("DELETE FROM watchlist WHERE symbol=? AND status='candidate'", (symbol,))
        return True

    def run_claim(self, market: str, slot: str, now: float) -> bool:
        """예정 시각(slot)을 한 번만 차지한다. 재시작해도 같은 slot 은 다시 돌지 않는다."""
        return self.db.execute("INSERT OR IGNORE INTO agent_runs(market, slot, started_at) VALUES (?, ?, ?)",
                               (market, slot, now)).rowcount > 0

    # OAuth
    def oauth_put(self, kind: str, key: str, value: dict, expires_at: float | None = None) -> None:
        self.db.execute(
            "INSERT OR REPLACE INTO oauth(kind, key, value_json, expires_at) VALUES (?, ?, ?, ?)",
            (kind, key, json.dumps(value), expires_at),
        )

    def oauth_get(self, kind: str, key: str) -> dict | None:
        row = self._one("SELECT value_json, expires_at FROM oauth WHERE kind=? AND key=?", (kind, key))
        if not row or (row["expires_at"] is not None and row["expires_at"] < time.time()):
            return None
        return json.loads(row["value_json"])

    def oauth_delete(self, kind: str, key: str) -> None:
        self.db.execute("DELETE FROM oauth WHERE kind=? AND key=?", (kind, key))
