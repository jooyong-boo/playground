"""증류 모델 평가: 혼동어 시험 세트(distill_test.tsv)·보류 500·벤치. 실행: uv run python -m train.eval_distill → train/RESULT_distill.md"""
import difflib
import subprocess
from functools import cache
from pathlib import Path

from train import data, distill, evaluate

ROOT = Path(__file__).parent.parent
BIN = ROOT / "core" / "target" / "release" / "spell-core"
DISTILL_DIR = evaluate.MODELS / "et5-distill"
RESULT = Path(__file__).parent / "RESULT_distill.md"


def _run(cmd: str, et5: Path, sentences: list[str]) -> list[str]:
    out = subprocess.run([str(BIN), cmd, "--et5", str(et5), "--kiwi", str(evaluate.KIWI_DIR)],
                         input="".join(s + "\n" for s in sentences), capture_output=True, text=True, check=True, timeout=3600)
    return [l for l in out.stdout.splitlines() if not l.startswith("rss_mb")]


def suggest(et5: Path, sentences: list[str]) -> list[list[tuple[str, str]]]:
    return [[tuple(p.split("→", 1)) for p in l.split("\t") if "→" in p] for l in _run("suggest", et5, sentences)]


def judge(et5: Path, sentences: list[str]) -> list[bool]:
    return [l.split("\t")[0] == "1" for l in _run("judge", et5, sentences)]


def fixed(src: str, tgt: str, fixes: list[tuple[str, str]]) -> bool:
    """고친 결과에 정답 쪽 바뀐 말이 들어가고 틀린 쪽 말은 사라졌나(다른 곳을 더 고친 것은 따지지 않는다)."""
    out = src
    for w, f in fixes:
        out = out.replace(w, f, 1)
    a, b = src.split(), tgt.split()
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(a=a, b=b, autojunk=False).get_opcodes():
        if op != "equal" and " ".join(b[j1:j2]).replace(" ", "") not in out.replace(" ", ""):
            return False
    return distill.norm(out) != distill.norm(src)


@cache
def scores(et5: Path) -> dict[str, float]:
    rows = distill.read_testset()
    got = dict(zip([r["src"] for r in rows], suggest(et5, [r["src"] for r in rows])))
    rate = lambda kind, ok: sum(ok(r) for r in rows if r["kind"] == kind) / sum(r["kind"] == kind for r in rows)  # noqa: E731
    wrong, ok, context = evaluate._fixtures()
    bench = dict(zip(wrong + ok, judge(et5, wrong + ok)))
    holdout = data.read_holdout()
    return {
        "wrong": rate("wrong", lambda r: fixed(r["src"], r["tgt"], got[r["src"]])),
        "right_fp": rate("right", lambda r: bool(got[r["src"]])),
        "right_fp_spell": rate("right", lambda r: any(w.replace(" ", "") != f.replace(" ", "") for w, f in got[r["src"]])),
        "hand": rate("hand", lambda r: fixed(r["src"], r["tgt"], got[r["src"]])),
        "holdout_fp": sum(judge(et5, holdout)) / len(holdout),
        "bench_fp": sum(bench[s] for s in ok) / len(ok),
        "context": sum(bench[s] for s in context) / len(context),
        "total": sum(bench[s] for s in wrong) / len(wrong),
    }


def main() -> None:
    rows = [("원본 et5 (+거름망)", scores(evaluate.ORIG_DIR)), ("증류 et5-distill", scores(DISTILL_DIR))]
    lines = ["# 혼동어 증류 결과", "",
             "| 모델 | 혼동어 틀린 150 정답대로 | 혼동어 맞게 쓴 150 오탐 (띄어쓰기 빼면) | 출처 예문 42 정답대로 | 보류 500 오탐 | 벤치 오탐 | 벤치 문맥 | 벤치 전체 |",
             "|---|---|---|---|---|---|---|---|"]
    lines += [f"| {n} | {s['wrong']:.0%} | {s['right_fp']:.0%} ({s['right_fp_spell']:.1%}) | {s['hand']:.0%} | {s['holdout_fp']:.1%} | {s['bench_fp']:.0%} | {s['context']:.0%} | {s['total']:.0%} |"
              for n, s in rows]
    lines += ["| Gemma 4 31B (선생, 참고) | 100% (시험 세트를 이 모델로 검수해 만듦) | 0% (0%) (같음) | 100% (같음) | 약 9% (scratchpad model_bench, 교정문 방식) | 0% | 정답대로 26/28 | 정답대로 48/50 |", "",
              "- 혼동어 시험 세트는 Gemma 4 31B 가 되돌린 틀린 문장·고치지 않은 맞는 문장만 남겼다. 그래서 선생은 100% 이고, 학생이 선생 실력을 얼마나 옮겨 받았는지를 본다.",
              "- 출처 예문 42(손으로 쓴 문장 몫)은 국립국어원 페이지 예문에 혼동어를 바꿔 넣은 것이다. 학습 문장(대화체)과 모양이 달라 일반화를 본다."]
    old = RESULT.read_text(encoding="utf-8") if RESULT.exists() else ""
    rounds = old[old.index("## 학습 회차"):] if "## 학습 회차" in old else ""  # 손으로 적는 회차 기록은 지키기
    RESULT.write_text("\n".join(lines) + "\n" + ("\n" + rounds if rounds else ""), encoding="utf-8")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
