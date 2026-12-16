"""ET5 바꿔 쓰기 거름망을 엔진(spell-core)에 넣은 결과 (.harness/tasks/et5-rewrite-filter.md)."""
import subprocess
from pathlib import Path

from tests.test_rewrite import FIXES, REWRITES
from train import data, evaluate
from train.rewrite import is_rewrite

CORE = Path(__file__).parent.parent / "core"
BIN = CORE / "target" / "release" / "spell-core"
ENGINE = ["--et5", str(evaluate.ORIG_DIR), "--kiwi", str(evaluate.KIWI_DIR)]
# 판별기 경계 사례: 짧은 자모 차이, 띄어쓰기만, 문장부호만, 영문 (폭 2·3 은 REWRITES·FIXES 가 다룬다)
EDGES = [("가", "각"), ("가", "갃"), ("가나", "다라"), ("할 수 있다", "할수있다"), ("그래", "그래?"), ("abc", "abd"),
         ("오늘 회의 했어", "오늘 회의했어요"), ("문안하게", "무난하게"), ("뵈요", "봬요"), ("할 지", "할지")]


def _run(*args: str, text: str) -> list[str]:
    subprocess.run(["cargo", "build", "--release", "-q"], cwd=CORE, check=True)
    out = subprocess.run([str(BIN), *args], input=text, capture_output=True, text=True, timeout=600)
    assert out.returncode == 0, out.stderr
    return out.stdout.splitlines()


def test_rust_rewrite_matches_python():
    """[task:et5-rewrite-filter:T-01] 엔진의 바꿔 쓰기 판별이 train/rewrite.py 와 같은 판정을 낸다."""
    pairs = REWRITES + FIXES + EDGES
    got = _run("rewrite", text="".join(f"{a}\t{b}\n" for a, b in pairs))
    assert got == ["1" if is_rewrite(a, b) else "0" for a, b in pairs]


def test_suggest_drops_rewrites_keeps_typos():
    """[task:et5-rewrite-filter:T-02] suggest 가 바꿔 쓰기 지적은 내지 않고 진짜 오타 지적은 낸다."""
    rewrite1, rewrite2, typo = _run("suggest", *ENGINE, text="뷁이네\n않고쳐줘요\n어제 회의 됬다고 했잖아\n")
    # 거름망 전 엔진은 뷁이네→튼이네, 않고쳐줘요→안 하고 쳐줘요. 바꿔 쓰기를 버리면 Kiwi 의 진짜 교정(안고쳐줘요)은 남아도 된다
    assert rewrite1 == "" and "안 하고" not in rewrite2
    assert "됐" in typo


def _judge(sentences: list[str], et5=evaluate.ORIG_DIR) -> list[bool]:
    engine = ["--et5", str(et5), "--kiwi", str(evaluate.KIWI_DIR)]
    lines = _run("judge", *engine, text="".join(s + "\n" for s in sentences))
    return [l.split("\t")[0] == "1" for l in lines if not l.startswith("rss_mb")]


def test_app_judge_bench_gate():
    """[task:et5-rewrite-filter:T-03] 앱 판정(judge)에 거름망이 걸려도 벤치 오탐 0%, 문맥 ≥57%, 전체 ≥68%."""
    wrong, ok, context = evaluate._fixtures()
    flagged = dict(zip(wrong + ok, _judge(wrong + ok)))
    assert not any(flagged[s] for s in ok)
    assert sum(flagged[s] for s in context) / len(context) >= 0.57
    assert sum(flagged[s] for s in wrong) / len(wrong) >= 0.68


def test_app_judge_holdout_false_positives():
    """[task:et5-rewrite-filter:T-04] 맞는 문장 500개에서 spell-core 오탐률이 20% 이하."""
    holdout = data.read_holdout()
    assert len(holdout) == 500
    rate = sum(_judge(holdout)) / len(holdout)
    assert rate <= 0.20, rate
