import csv
from pathlib import Path

FIXTURES = Path(__file__).parent.parent / "bench" / "fixtures.tsv"
KNOWN_WRONG = ["맞춤뻡이 틀렸습니다", "어의없네 진짜", "할수있다", "됬다고 했잖아"]


def test_fixture_set():
    """[task:spell-alarm-phase1:T-05] wrong 15·ok 15문장이고 조사 문서 4문장이 wrong 이다."""
    with FIXTURES.open(encoding="utf-8") as f:
        rows = list(csv.DictReader(f, delimiter="\t"))
    labels = [r["label"] for r in rows]
    assert labels.count("wrong") == 15
    assert labels.count("ok") == 15
    by_text = {r["text"]: r["label"] for r in rows}
    assert all(by_text.get(t) == "wrong" for t in KNOWN_WRONG)
