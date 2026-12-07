"""원본과 새 모델의 오탐률·벤치 탐지율. 실행: uv run python -m train.evaluate  → train/RESULT.md"""
import csv
from functools import cache
from glob import glob
from pathlib import Path

from bench import engines
from train.rewrite import is_rewrite

MODELS = Path.home() / "Library" / "Application Support" / "spell-alarm" / "models"
ORIG_DIR = MODELS / "et5"
FT_DIR = MODELS / "et5-ft"
KIWI_DIR = MODELS / "kiwi"
RESULT = Path(__file__).parent / "RESULT.md"
FIXTURES = Path(__file__).parent.parent / "bench" / "fixtures_v2.tsv"


def hf_original_dir() -> str:
    """앱이 받는 원본 ONNX(hueyjeong/et5-typos-corrector-onnx-q8)의 HF 캐시 폴더."""
    return glob(engines.MODEL_GLOB)[0]


@cache
def _model(root: Path) -> engines.Et5:
    return engines.Et5(str(root))


def flags(root: Path, sentences: list[str], drop_rewrites: bool = False) -> list[bool]:
    """drop_rewrites: 바꿔 쓰기로 보이는 교정은 판정에서 버린다(학습 없이 거름망만 쓴 비교 기준)."""
    m = _model(root)

    def filtered(t: str) -> str:
        fixed = m.correct(t)
        return t if is_rewrite(t, fixed) else fixed

    fix = filtered if drop_rewrites else m.correct
    return [engines.et5_check(s, correct=fix) for s in sentences]


def false_positive_rate(root: Path, sentences: list[str], drop_rewrites: bool = False) -> float:
    return sum(flags(root, sentences, drop_rewrites)) / len(sentences)


@cache
def _fixtures() -> tuple[list[str], list[str], list[str]]:
    with FIXTURES.open(encoding="utf-8") as f:
        rows = list(csv.DictReader(f, delimiter="\t"))
    wrong = [r["text"] for r in rows if r["label"] == "wrong"]
    ok = [r["text"] for r in rows if r["label"] == "ok"]
    return wrong, ok, [t for t in wrong if not engines.hunspell_check(t)]  # 문맥 오류 = hunspell 이 못 잡은 wrong


def bench_scores(root: Path, drop_rewrites: bool = False) -> dict[str, float]:
    wrong, ok, context = _fixtures()
    rate = lambda xs: sum(flags(root, xs, drop_rewrites)) / len(xs)  # noqa: E731
    return {"context": rate(context), "total": rate(wrong), "false_positive": rate(ok)}


def main() -> None:
    from train.data import read_holdout

    holdout = read_holdout()
    rows = []
    for name, root, drop in [("원본 et5", ORIG_DIR, False), ("원본 + 바꿔 쓰기 거름망(학습 없음)", ORIG_DIR, True),
                             ("다시 학습한 et5-ft", FT_DIR, False)]:
        b = bench_scores(root, drop)
        rows.append(f"| {name} | {false_positive_rate(root, holdout, drop):.1%} | {b['context']:.0%} | {b['total']:.0%} | {b['false_positive']:.0%} |")
    changed = [(s, o, n) for s, o, n in zip(holdout, flags(ORIG_DIR, holdout), flags(FT_DIR, holdout)) if o != n]
    lines = ["# et5 다시 학습 결과", "",
             "| 모델 | 보류 500문장 오탐률 | 벤치 문맥 탐지율 | 벤치 전체 탐지율 | 벤치 오탐률 |", "|---|---|---|---|---|", *rows, "",
             "## 보류 세트에서 판정이 바뀐 문장 (원본 → 새 모델, O = 고치라고 함)", "",
             *[f"- {'O' if o else '-'} → {'O' if n else '-'} {s}" for s, o, n in changed]]
    RESULT.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines[:6]))


if __name__ == "__main__":
    main()
