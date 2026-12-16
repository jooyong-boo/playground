"""학습 데이터: 목록 파일(manifest.json)에서 라이선스를 확인한 뒤 맞는 구어체 문장을 모은다.

실행: uv run --group train python -m train.data   (보류 세트 후보 1000문장을 출력)
"""
import csv
import io
import json
import random
import re
import urllib.request
from pathlib import Path

from bench.engines import kiwi_check

MANIFEST = Path(__file__).parent / "manifest.json"
HOLDOUT = Path(__file__).parent / "holdout.txt"
FIXTURES = Path(__file__).parent.parent / "bench" / "fixtures_v2.tsv"
CACHE = Path.home() / "Library" / "Application Support" / "spell-alarm" / "train" / "cache"
ALLOWED_LICENSES = {"mit", "apache-2.0", "aihub"}
HOLDOUT_SIZE = 500
MIN_LEN, MAX_LEN = 4, 60
SEED = 42
HANGUL = re.compile(r"[가-힣]")


class LicenseError(ValueError):
    pass


def load_manifest(path: Path) -> list[dict]:
    entries = json.loads(path.read_text(encoding="utf-8"))
    for e in entries:
        if str(e.get("license", "")).lower() not in ALLOWED_LICENSES:
            raise LicenseError(f"허용 안 된 라이선스: {e.get('name')} ({e.get('license')})")
    return entries


def _download(entry: dict) -> list[str]:
    rows = []
    with urllib.request.urlopen(entry["url"], timeout=60) as resp:
        if entry["format"] == "csv":
            for r in csv.DictReader(io.TextIOWrapper(resp, encoding="utf-8")):
                rows += [r[f] for f in entry["fields"]]
        else:  # jsonl: 앞에서부터 max_rows 줄만 읽고 끊는다(전체 파일이 1.7GB)
            for i, line in enumerate(io.TextIOWrapper(resp, encoding="utf-8")):
                if i >= entry.get("max_rows", 10**9):
                    break
                r = json.loads(line)
                rows += [r[f] for f in entry["fields"] if r.get(f)]
    return rows


def fetch_rows(entry: dict) -> list[str]:
    cached = CACHE / (re.sub(r"\W", "_", entry["name"]) + ".txt")
    if not cached.is_file():
        rows = [re.sub(r"\s+", " ", r) for r in _download(entry)]
        cached.parent.mkdir(parents=True, exist_ok=True)
        cached.write_text("\n".join(rows), encoding="utf-8")
    return cached.read_text(encoding="utf-8").splitlines()


def _sentences(text: str) -> list[str]:
    return [s.strip() for s in re.split(r"[.?!\n]", text) if s.strip()]


def _usable(s: str) -> bool:
    return MIN_LEN <= len(s) <= MAX_LEN and bool(HANGUL.search(s)) and "http" not in s


def bench_sentences() -> set[str]:
    with FIXTURES.open(encoding="utf-8") as f:
        return {r["text"] for r in csv.DictReader(f, delimiter="\t")}


def sentence_pool(path: Path = MANIFEST) -> list[str]:
    """중복 없는 맞는 문장들. 벤치 문장은 빼고, Kiwi 가 오타로 보는 문장도 뺀다."""
    entries = load_manifest(path)  # 내려받기 전에 라이선스부터 거른다
    bench = bench_sentences()
    pool = dict.fromkeys(s for e in entries for row in fetch_rows(e) for s in _sentences(row)
                         if _usable(s) and s not in bench)
    return [s for s in pool if not kiwi_check(s)]


def split(pool: list[str]) -> tuple[list[str], list[str]]:
    """(보류 세트, 학습용)."""
    shuffled = pool[:]
    random.Random(SEED).shuffle(shuffled)
    return shuffled[:HOLDOUT_SIZE], shuffled[HOLDOUT_SIZE:]


def read_holdout() -> list[str]:
    return HOLDOUT.read_text(encoding="utf-8").splitlines()


if __name__ == "__main__":
    # holdout.txt 는 손으로 정리한 것이다(아래 후보 중 원본 et5 가 고치라고 한 문장을 사람이 보고 진짜 오류면 뺌).
    # 이 명령은 후보만 보여 주고 holdout.txt 를 덮어쓰지 않는다
    holdout, rest = split(sentence_pool())
    print("\n".join(holdout + rest[:HOLDOUT_SIZE]))
