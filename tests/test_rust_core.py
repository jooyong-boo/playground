"""Rust 판정 엔진(core/)을 실행 파일로 불러 Python 판정과 비교한다."""

import csv
import glob
import statistics
import subprocess
from functools import cache
from pathlib import Path

from bench import engines
from bench.prefilter import prefilter

ROOT = Path(__file__).parent.parent
CORE = ROOT / "core"
BIN = CORE / "target" / "release" / "spell-core"
FIXTURES = ROOT / "bench" / "fixtures_v2.tsv"
P95_LIMIT_MS = 400
RSS_LIMIT_MB = 1536


@cache
def _build() -> None:
    subprocess.run(["cargo", "build", "--release", "-q"], cwd=CORE, check=True)


def _run(args: list[str], stdin: str = "") -> subprocess.CompletedProcess:
    _build()
    return subprocess.run([str(BIN), *args], input=stdin, capture_output=True, text=True)


def _texts() -> list[str]:
    with FIXTURES.open(encoding="utf-8") as f:
        return [r["text"] for r in csv.DictReader(f, delimiter="\t")]


@cache
def _judge() -> tuple[list[bool], list[float], float]:
    et5_dir = glob.glob(engines.MODEL_GLOB)[0]
    kiwi_dir = str(Path(__import__("kiwipiepy_model").get_model_path()))
    out = _run(["judge", "--et5", et5_dir, "--kiwi", kiwi_dir], "\n".join(_texts()) + "\n")
    lines = out.stdout.strip().splitlines()
    flags, ms, rss = [], [], 0.0
    for line in lines:
        key, value = line.split("\t")
        if key == "rss_mb":
            rss = float(value)
        else:
            flags.append(key == "1")
            ms.append(float(value))
    return flags, ms, rss


def test_rust_judge_matches_python():
    """[task:spell-alarm-rust-core:T-02] Rust et5 OR Kiwi 판정이 100문장에서 Python 과 같다."""
    texts = _texts()
    python = [engines.kiwi_check(t) or engines.et5_check(t) for t in texts]
    flags, _, _ = _judge()
    assert len(flags) == len(texts)
    assert [t for t, p, r in zip(texts, python, flags) if p != r] == []


def test_rust_judge_speed_and_memory():
    """[task:spell-alarm-rust-core:T-03] 문장 1개 판정 p95 ≤ 400ms, 상주 메모리 ≤ 1.5GB."""
    _, ms, rss = _judge()
    assert len(ms) == 100
    p95 = sorted(ms)[94]
    assert p95 <= P95_LIMIT_MS, (p95, statistics.median(ms))
    assert 0 < rss <= RSS_LIMIT_MB


def test_rust_prefilter_matches_python():
    """[task:spell-alarm-rust-core:T-04] Rust 거르기가 Python prefilter 와 같은 결과를 낸다(테스트 6개 예 + 100문장)."""
    samples = [
        "https://github.com 여기 들어가 봐",
        "고마워 🙏",
        "`npm install` 다시 해 봐",
        "@홍길동 Gildong 이거 봐 주세요",
        "@boo 확인 부탁해",
        "사파리\xa0입력창",
    ] + _texts()
    out = _run(["prefilter"], "\n".join(samples) + "\n")
    assert out.returncode == 0, out.stderr
    assert out.stdout.splitlines() == [prefilter(s) for s in samples]


def test_rust_secure_field_rule():
    """[task:spell-alarm-rust-core:T-05] 역할·서브롤 AXSecureTextField 또는 UIA IsPassword 면 읽지 않는다."""
    cases = {
        ("AXTextField", "AXSecureTextField", "0"): "1",
        ("AXSecureTextField", "", "0"): "1",
        ("Edit", "", "1"): "1",
        ("AXTextArea", "", "0"): "0",
        ("Edit", "", "0"): "0",
    }
    for args, expected in cases.items():
        out = _run(["secure", *args])
        assert out.stdout.strip() == expected, (args, out.stdout, out.stderr)
