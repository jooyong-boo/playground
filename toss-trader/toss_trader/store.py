"""SQLite 저장소: 관심종목·태그·알림·규칙·한도·주문 시도·OAuth."""
import json
import sqlite3
import time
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
