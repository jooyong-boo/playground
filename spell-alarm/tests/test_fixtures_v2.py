import csv
import re
from pathlib import Path

from bench.engines import hunspell_check

FIXTURES = Path(__file__).parent.parent / "bench" / "fixtures_v2.tsv"
MIXED = re.compile(r"[A-Za-z]|https?://|@|`|[\U0001F300-\U0001FAFF]")
MIN_CONTEXT_ERRORS = 25
MIN_MIXED_OK = 10


def _rows() -> list[dict[str, str]]:
    with FIXTURES.open(encoding="utf-8") as f:
        return list(csv.DictReader(f, delimiter="\t"))


def test_fixture_v2_counts_and_notes():
    """[task:spell-alarm-ai-eval:T-01] wrong 50·ok 50이고 모든 wrong 에 바른 표기 note 가 있다."""
    rows = _rows()
    wrong = [r for r in rows if r["label"] == "wrong"]
    assert len(wrong) == 50
    assert len([r for r in rows if r["label"] == "ok"]) == 50
    assert all(r["note"].strip() for r in wrong)


def test_fixture_v2_context_errors():
    """[task:spell-alarm-ai-eval:T-02] wrong 중 25문장 이상은 hunspell 이 못 잡는 문맥 오류다."""
    wrong = [r["text"] for r in _rows() if r["label"] == "wrong"]
    missed = [t for t in wrong if not hunspell_check(t)]
    assert len(missed) >= MIN_CONTEXT_ERRORS, missed


def test_fixture_v2_mixed_ok():
    """[task:spell-alarm-ai-eval:T-03] ok 중 10문장 이상에 영어·URL·멘션·이모지·코드가 섞여 있다."""
    ok = [r["text"] for r in _rows() if r["label"] == "ok"]
    assert len([t for t in ok if MIXED.search(t)]) >= MIN_MIXED_OK
