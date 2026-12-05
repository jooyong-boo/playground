"""Kiwi·et5 빔 탐색을 100문장으로 재서 bench/RESULT_v3.md 로 남긴다.

실행: uv run python -m bench.run_v3
메모리는 엔진(조합이면 두 엔진 함께)을 새 프로세스에 올려 잰 최대 RSS.
"""

import multiprocessing
import resource
from pathlib import Path

from bench import engines
from bench.run_v2 import load_fixtures, run_engine, stats

RESULT = Path(__file__).parent / "RESULT_v3.md"
WARMUP = "오늘 회의는 세 시야"


def et5_or_kiwi(text: str) -> bool:
    return engines.kiwi_check(text) or engines.et5_check(text)


def et5_beam_or_kiwi(text: str) -> bool:
    return engines.kiwi_check(text) or engines.et5_beam_check(text)


def load_both(check):
    """조합은 짧은 쪽에서 끝나지 않게 두 엔진을 모두 올린다."""
    def run(text: str) -> bool:
        engines.kiwi_check(text)
        return check(text)
    return run


CANDIDATES = {
    "Kiwi (typos=basic)": engines.kiwi_check,
    "et5 (그리디)": engines.et5_check,
    "et5 빔5": engines.et5_beam_check,
    "et5 OR Kiwi": et5_or_kiwi,
    "et5 빔5 OR Kiwi": et5_beam_or_kiwi,
}
MEMORY_LOADERS = {
    "Kiwi (typos=basic)": engines.kiwi_check,
    "et5 (그리디)": engines.et5_check,
    "et5 빔5": engines.et5_beam_check,
    "et5 OR Kiwi": load_both(engines.et5_check),
    "et5 빔5 OR Kiwi": load_both(engines.et5_beam_check),
}


def memory_mb(name: str) -> float:
    MEMORY_LOADERS[name](WARMUP)
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024 / 1024  # macOS 는 바이트 단위


def main() -> None:
    fixtures = load_fixtures()
    hun = [engines.hunspell_check(r["text"]) for r in fixtures]
    context_idx = [i for i, r in enumerate(fixtures) if r["label"] == "wrong" and not hun[i]]
    with multiprocessing.get_context("spawn").Pool(1, maxtasksperchild=1) as pool:
        mem = {name: pool.apply(memory_mb, (name,)) for name in CANDIDATES}
    lines = [
        "# Kiwi·et5 빔 탐색 평가 (100문장)",
        "",
        "## 관문 판정",
        "",
        "(작성 전)",
        "",
        "## 엔진별 결과 (모두 CPU)",
        "",
        f"문맥 오류 = hunspell 이 못 잡은 wrong 문장 {len(context_idx)}개. 메모리 = 엔진(조합은 두 엔진 함께)을 새 프로세스에 올린 최대 RSS.",
        "",
        "| 엔진 | 문맥 오류 탐지율 | 전체 탐지율 | 오탐률 | p50(ms) | p95(ms) | 메모리(MB) |",
        "|---|---|---|---|---|---|---|",
    ]
    flags_by = {}
    for name, check in CANDIDATES.items():
        flags, ms = run_engine(check, fixtures)
        s = stats(fixtures, flags, ms, context_idx)
        flags_by[name] = flags
        lines.append(
            f"| {name} | {s['context']:.0%} | {s['detect']:.0%} | {s['false_pos']:.0%} | {s['p50']:.0f} | {s['p95']:.0f} | {mem[name]:.0f} |"
        )
    names = list(CANDIDATES)
    lines += ["", "## 문장별 판정 (O = 오류로 판정)", "", "| 문장 | 정답 | " + " | ".join(names) + " |"]
    lines.append("|---|---|" + "---|" * len(names))
    for i, row in enumerate(fixtures):
        lines.append(f"| {row['text']} | {row['label']} | " + " | ".join("O" if flags_by[n][i] else "" for n in names) + " |")
    RESULT.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines[6 : 12 + len(CANDIDATES)]))


if __name__ == "__main__":
    main()
