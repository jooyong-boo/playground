import pytest

from bench.run import summarize


def test_summarize_metrics():
    """[task:spell-alarm-phase1:T-08] 탐지율·오탐률·p50·p95를 정확히 계산한다."""
    rows = [("wrong", i < 8, float(i + 1)) for i in range(10)]
    rows += [("ok", i < 1, float(i + 11)) for i in range(10)]
    s = summarize(rows)
    assert s["detect"] == pytest.approx(0.8)
    assert s["false_pos"] == pytest.approx(0.1)
    assert s["p50"] == pytest.approx(10.5)
    assert s["p95"] == pytest.approx(19.0)
