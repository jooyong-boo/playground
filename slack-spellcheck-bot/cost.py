"""usage.jsonl 을 집계해 모델별·일별 Claude 비용(USD)을 보여 준다. 사용: python cost.py [usage.jsonl]"""
import json
import os
import sys
from collections import defaultdict
from pathlib import Path

# 1M 토큰당 USD (입력, 출력). 2026-12 기준 Claude API 가격, 프롬프트 100K 토큰 이하 구간.
# ponytail: 가격 하드코딩, 가격이 바뀌면 이 표만 고친다.
PRICES = {
    "claude-haiku-5-5": (0.10, 0.50),
    "claude-sonnet-5-5": (2.00, 10.00),
}
CACHE_READ_RATE = 0.1  # 캐시 읽기는 입력 단가의 0.1배
CACHE_WRITE_RATE = 1.25  # 5분 캐시 쓰기는 1.25배
DAYS_PER_MONTH = 30


def row_usd(row: dict) -> float:
    inp, out = PRICES[row["model"]]
    tokens_in = (row["input_tokens"]
                 + row.get("cache_read_input_tokens", 0) * CACHE_READ_RATE
                 + row.get("cache_creation_input_tokens", 0) * CACHE_WRITE_RATE)
    return (tokens_in * inp + row["output_tokens"] * out) / 1_000_000


def summarize(rows: list[dict]) -> dict:
    by_model = defaultdict(lambda: {"calls": 0, "input_tokens": 0, "output_tokens": 0, "usd": 0.0})
    by_day = defaultdict(float)
    unknown = defaultdict(int)
    for row in rows:
        if row["model"] not in PRICES:
            unknown[row["model"]] += 1
            continue
        usd = row_usd(row)
        m = by_model[row["model"]]
        m["calls"] += 1
        m["input_tokens"] += row["input_tokens"]
        m["output_tokens"] += row["output_tokens"]
        m["usd"] += usd
        by_day[row["ts"][:10]] += usd
    total = sum(m["usd"] for m in by_model.values())
    calls = sum(m["calls"] for m in by_model.values())
    return {
        "by_model": dict(by_model),
        "by_day": dict(sorted(by_day.items())),
        "unknown_models": dict(unknown),
        "total_usd": total,
        "calls": calls,
        "usd_per_call": total / calls if calls else 0.0,
        "monthly_estimate_usd": total / len(by_day) * DAYS_PER_MONTH if by_day else 0.0,
    }


def main() -> None:
    path = Path(sys.argv[1] if len(sys.argv) > 1 else os.environ.get("USAGE_LOG", "usage.jsonl"))
    if not path.exists():
        sys.exit(f"사용량 파일이 없습니다: {path}")
    rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    s = summarize(rows)
    print(f"호출 {s['calls']}건 · 합계 ${s['total_usd']:.4f} · 호출당 ${s['usd_per_call']:.6f}")
    print(f"30일 환산 추정 ${s['monthly_estimate_usd']:.2f} (기록된 {len(s['by_day'])}일 평균 기준)")
    print("\n[모델별]")
    for model, m in s["by_model"].items():
        print(f"  {model}: {m['calls']}건, 입력 {m['input_tokens']:,} / 출력 {m['output_tokens']:,} 토큰, ${m['usd']:.4f}")
    for model, n in s["unknown_models"].items():
        print(f"  ⚠️ 가격표에 없는 모델 {model}: {n}건 (cost.py PRICES 에 추가 필요)")
    print("\n[일별]")
    for day, usd in s["by_day"].items():
        print(f"  {day}: ${usd:.4f}")


if __name__ == "__main__":
    main()
