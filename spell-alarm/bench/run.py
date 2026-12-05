"""시험 세트로 엔진별 탐지율·오탐률·지연을 재서 bench/RESULT.md 로 남긴다.

실행: uv run python -m bench.run
"""

import csv
import math
import multiprocessing
import resource
import statistics
import subprocess
import time
from pathlib import Path

from bench import engines

FIXTURES = Path(__file__).parent / "fixtures.tsv"
RESULT = Path(__file__).parent / "RESULT.md"
WARMUP = "오늘 회의는 세 시야"  # hunspell 이 통과시키는 문장이라 조합에서도 et5 까지 로드된다


def summarize(rows: list[tuple[str, bool, float]]) -> dict[str, float]:
    """rows: (label, 오류로 판정했는지, 지연 ms). p95 는 최근접 순위 방식."""
    wrong = [flag for label, flag, _ in rows if label == "wrong"]
    ok = [flag for label, flag, _ in rows if label == "ok"]
    ms = sorted(m for _, _, m in rows)
    return {
        "detect": sum(wrong) / len(wrong),
        "false_pos": sum(ok) / len(ok),
        "p50": statistics.median(ms),
        "p95": ms[math.ceil(0.95 * len(ms)) - 1],
    }


def load_fixtures() -> list[dict[str, str]]:
    with FIXTURES.open(encoding="utf-8") as f:
        return list(csv.DictReader(f, delimiter="\t"))


def timed(check, text: str) -> tuple[bool, float]:
    start = time.perf_counter()
    flag = check(text)
    return flag, (time.perf_counter() - start) * 1000


def measure(check, fixtures) -> tuple[dict[str, float], list]:
    timed(check, WARMUP)
    results = [(r, *timed(check, r["text"])) for r in fixtures]
    stats = summarize([(r["label"], flag, ms) for r, flag, ms in results])
    return stats, [(r["text"], r["label"], flag) for r, flag, _ in results]


def both(text: str) -> bool:
    return engines.hunspell_check(text) or engines.et5_check(text)


CANDIDATES = {
    "hunspell": engines.hunspell_check,
    "et5": engines.et5_check,
    "hunspell OR et5": both,
}


def _child_rss_mb() -> float:
    """hunspell -a 자식 프로세스 메모리 (없으면 0)."""
    if not engines._hunspell.cache_info().currsize:
        return 0.0
    pid = engines._hunspell().proc.pid
    rss_kb = subprocess.run(["ps", "-o", "rss=", "-p", str(pid)], capture_output=True, text=True).stdout
    return int(rss_kb.strip() or 0) / 1024


def probe(name: str) -> tuple[float, float]:
    """새 프로세스에서 엔진 하나만 로드해 첫 호출 시간(ms)과 상주 메모리(MB, 자식 포함)를 잰다."""
    load_ms = timed(CANDIDATES[name], WARMUP)[1]
    self_mb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024 / 1024  # macOS 는 바이트 단위
    return load_ms, self_mb + _child_rss_mb()


def keep_gate_section() -> str:
    """손으로 적은 관문 판정을 다시 실행해도 지우지 않는다."""
    if not RESULT.exists():
        return "## 관문 판정\n\n(작성 전)\n"
    text = RESULT.read_text(encoding="utf-8")
    return text[text.index("## 관문 판정"):text.index("## 엔진별 결과")].rstrip() + "\n"


def main() -> None:
    fixtures = load_fixtures()
    with multiprocessing.get_context("spawn").Pool(1, maxtasksperchild=1) as pool:
        probes = {name: pool.apply(probe, (name,)) for name in CANDIDATES}
    lines = [
        "# 1단계 벤치마크 결과",
        "",
        keep_gate_section(),
        "## 엔진별 결과",
        "",
        "첫 호출·메모리는 엔진마다 새 프로세스에서 쟀다(메모리 = 파이썬 최대 RSS + hunspell 자식 RSS).",
        "",
        "| 엔진 | 탐지율 | 오탐률 | 첫 호출(ms) | p50(ms) | p95(ms) | 상주 메모리(MB) |",
        "|---|---|---|---|---|---|---|",
    ]
    details = []
    for name, check in CANDIDATES.items():
        s, per = measure(check, fixtures)
        load_ms, rss_mb = probes[name]
        lines.append(
            f"| {name} | {s['detect']:.0%} | {s['false_pos']:.0%} | {load_ms:.0f} | {s['p50']:.1f} | {s['p95']:.1f} | {rss_mb:.0f} |"
        )
        details.append((name, per))
    lines.append("")
    lines += ["## 문장별 판정 (O = 오류로 판정)", "", "| 문장 | 정답 | " + " | ".join(n for n, _ in details) + " |"]
    lines.append("|---|---|" + "---|" * len(details))
    for i, r in enumerate(fixtures):
        marks = " | ".join("O" if per[i][2] else "" for _, per in details)
        lines.append(f"| {r['text']} | {r['label']} | {marks} |")
    RESULT.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines[3:9 + len(CANDIDATES)]))


if __name__ == "__main__":
    main()
