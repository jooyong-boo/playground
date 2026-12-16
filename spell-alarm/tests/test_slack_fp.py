"""슬랙에서 나온 오탐을 거르는 거름망 (.harness/tasks/slack-fp-filter.md)."""
import csv
from pathlib import Path

from tests.test_rewrite_filter import ENGINE, _judge, _run
from train import data, evaluate

FP = Path(__file__).parent.parent / "bench" / "slack_fp.tsv"
HOLDOUT_FP_MAX = 0.188  # 거름망 넣기 전(et5-rewrite-filter) holdout 오탐률


def _rows(label: str) -> list[str]:
    with FP.open(encoding="utf-8") as f:
        return [r["text"] for r in csv.DictReader(f, delimiter="\t") if r["label"] == label]


def _suggest(sentences: list[str]) -> list[str]:
    return _run("suggest", "--modes", "spelling", *ENGINE, text="".join(s + "\n" for s in sentences))


def test_slack_ok_sentences_not_flagged():
    """[task:slack-fp-filter:T-01] 맞춤법 모드에서 slack_fp.tsv 의 ok 문장을 하나도 지적하지 않는다."""
    ok = _rows("ok")
    assert len(ok) == 6
    assert dict(zip(ok, _suggest(ok))) == {s: "" for s in ok}


def test_slack_wrong_sentence_still_flagged():
    """[task:slack-fp-filter:T-02] slack_fp.tsv 의 wrong 문장은 계속 지적한다."""
    wrong = _rows("wrong")
    assert wrong and all(_suggest(wrong))


def test_bench_gate_kept():
    """[task:slack-fp-filter:T-03] judge 기준 벤치 오탐 0%, 문맥 ≥57%, 전체 ≥68% 를 지킨다."""
    wrong, ok, context = evaluate._fixtures()
    flagged = dict(zip(wrong + ok, _judge(wrong + ok)))
    assert not any(flagged[s] for s in ok)
    assert sum(flagged[s] for s in context) / len(context) >= 0.57
    assert sum(flagged[s] for s in wrong) / len(wrong) >= 0.68


def test_holdout_fp_not_worse():
    """[task:slack-fp-filter:T-04] holdout 500문장 오탐률이 18.8% 보다 늘지 않는다."""
    holdout = data.read_holdout()
    assert len(holdout) == 500
    rate = sum(_judge(holdout)) / len(holdout)
    assert rate <= HOLDOUT_FP_MAX, rate
